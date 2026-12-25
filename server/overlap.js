'use strict';

/**
 * 真实去重的商圈客源重叠与竞争格局分析。
 *
 * 口径底线：
 * 1) N_target、N_peer 必须来自与合并任务完全相同的 area.location 与 radius；
 * 2) N_union 来自千舆 crowd-profile 合并去重；
 * 3) 重叠设备数 = N_target + N_peer - N_union（包含—排斥，精确去重）；
 * 4) 指标表示统计期内的共同到访/客群重叠，不代表先后迁移方向或消费流失。
 */

const amap = require('./amap');
const qianyu = require('./qianyu');
const mcp = require('./mcp');
const { fetchCommuteSummary } = require('./mcp-bridge');

// 经验分档阈值（公开、可传入覆盖参数现场调整）
const DEFAULT_THRESHOLDS = {
  highJaccard: 0.4,
  midJaccard: 0.2,
  highSimilarity: 0.95
};

const COMP_STEP_ORDER = ['锚点解析', '单点客群画像', '两两合并去重', '重叠与关系测算', '通勤可达校验', '分享与导航'];

// 同名同城输入统一对齐到标准商圈锚点，避免几十米地理编码漂移导致缓存与分母不一致
const CANONICAL_ANCHORS = [
  { label: '深圳大运中心', aliases: ['深圳大运中心', '大运中心'], cityKey: '深圳', lng: 114.216285, lat: 22.695974 },
  { label: '华强北', aliases: ['深圳华强北', '华强北商圈', '华强北'], cityKey: '深圳', lng: 114.087405, lat: 22.543854 },
  { label: '深圳会展中心', aliases: ['深圳会展中心', '会展中心'], cityKey: '深圳', lng: 114.059352, lat: 22.532423 },
  { label: '北京三里屯太古里', aliases: ['北京三里屯太古里', '三里屯太古里', '北京三里屯', '三里屯'], cityKey: '北京', lng: 116.45399, lat: 39.934871 },
  { label: '朝阳大悦城', aliases: ['北京朝阳大悦城', '朝阳大悦城'], cityKey: '北京', lng: 116.519009, lat: 39.924544 }
];

function findCanonicalAnchor(query, geo, explicitCity) {
  const q = String(query || '').replace(/\s+/g, '');
  const cityText = `${explicitCity || ''}${geo && geo.city ? geo.city : ''}${q}`;
  for (const anchor of CANONICAL_ANCHORS) {
    if (!cityText.includes(anchor.cityKey)) continue;
    const hit = anchor.aliases.some((a) => {
      if (q === a) return true;
      // 短泛称“会展中心”只在明确属于深圳时匹配
      if (a === '会展中心') return q === '会展中心' && cityText.includes('深圳');
      return a.length >= 3 && q.includes(a);
    });
    if (hit) return anchor;
  }
  return null;
}

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function round(v, digits = 4) {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return round(2 * R * Math.asin(Math.min(1, Math.sqrt(s))), 2);
}

/** 两圆几何相交面积（平方米），用于提示空间围栏重叠占比 */
function circleIntersectionAreaM2(r1, r2, dMeters) {
  const d = Math.max(0, Number(dMeters) || 0);
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
  if (d === 0) return Math.PI * Math.min(r1, r2) ** 2;
  const clamp = (x) => Math.max(-1, Math.min(1, x));
  const a1 = Math.acos(clamp((d * d + r1 * r1 - r2 * r2) / (2 * d * r1)));
  const a2 = Math.acos(clamp((d * d + r2 * r2 - r1 * r1) / (2 * d * r2)));
  const area = r1 * r1 * a1 + r2 * r2 * a2 - 0.5 * Math.sqrt(Math.max(0, (-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2)));
  return Math.max(0, area);
}

/** 两个离散分布的相似度 = 1 - 全变差距离（L1 距离的一半），范围 0–1 */
function distributionSimilarity(a = {}, b = {}) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  let l1 = 0;
  for (const k of keys) l1 += Math.abs((Number(a[k]) || 0) - (Number(b[k]) || 0));
  return round(Math.max(0, Math.min(1, 1 - 0.5 * l1)), 3);
}

function profileSimilarity(pA = {}, pB = {}) {
  const ageSimilarity = distributionSimilarity(pA.ageBuckets, pB.ageBuckets);
  const consumptionSimilarity = distributionSimilarity(pA.consumption, pB.consumption);
  return {
    ageSimilarity,
    consumptionSimilarity,
    similarity: round(0.5 * ageSimilarity + 0.5 * consumptionSimilarity, 3)
  };
}

function classifyRelation(jaccard, similarity, thresholds = DEFAULT_THRESHOLDS) {
  const th = { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) };
  const highOverlap = jaccard >= th.highJaccard;
  const lowOverlap = jaccard < th.midJaccard;
  const highSim = similarity >= th.highSimilarity;

  const overlapLevel = highOverlap ? 'high' : lowOverlap ? 'low' : 'mid';
  if (highOverlap && highSim) {
    return {
      code: 'head_on',
      name: '同质高重叠·直接竞争',
      overlapLevel,
      similarityLevel: 'high',
      strategyHint: '客群重合度和画像相似度都高：适合对比双方强势品类与品牌缺口，做差异化补位，避免照搬同质业态。'
    };
  }
  if (overlapLevel === 'mid' && highSim) {
    return {
      code: 'close_similar',
      name: '同偏好·中度重叠',
      overlapLevel,
      similarityLevel: 'high',
      strategyHint: '消费与年龄偏好接近且两成以上客群池重合：属于重点对标对象，建议比较各自独有客群占比与目的地品牌差异。'
    };
  }
  if (lowOverlap && highSim) {
    return {
      code: 'untapped_similar',
      name: '低重叠·同偏好潜客',
      overlapLevel,
      similarityLevel: 'high',
      strategyHint: '画像相似但同日重叠低：对方客群与本区域口味接近但较少交叉，适合做定向触达或同类品牌测试。'
    };
  }
  if (overlapLevel !== 'low' && !highSim) {
    return {
      code: overlapLevel === 'high' ? 'high_shared_diff' : 'shared_different',
      name: overlapLevel === 'high' ? '高重叠·客群偏好分化' : '客群重合·偏好分化',
      overlapLevel,
      similarityLevel: 'mid_or_low',
      strategyHint: '同一批设备两边都会去，但年龄/消费结构有差异：重点看消费等级差和各自独占比，判断是时段分工还是消费分层。'
    };
  }
  return {
    code: 'weak_link',
    name: '低重叠·弱相关',
    overlapLevel: 'low',
    similarityLevel: 'low',
    strategyHint: '重叠和画像相似度都不高：直接抢客关系弱，不建议仅凭距离近就判定为竞品。'
  };
}

function topEntries(map, n = 4) {
  return Object.entries(map || {})
    .filter(([name, share]) => name !== '其他' && Number(share) > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, share]) => ({ name: String(name).replace(/\([^)]*\)\s*$/, ''), share: round(Number(share), 4) }));
}

function publicProfile(p = {}) {
  return {
    population: Number(p.population) || 0,
    hasCar: p.hasCar != null ? round(Number(p.hasCar), 4) : null,
    ageBuckets: p.ageBuckets || {},
    consumption: p.consumption || {},
    genderShare: p.genderShare || {},
    topResident: topEntries(p.residentBizAreas, 5),
    topCities: topEntries(p.residentCities, 3)
  };
}

function computePairMetrics({ target, peer, targetProfile, peerProfile, unionProfile, thresholds }) {
  const na = Number(targetProfile && targetProfile.population) || 0;
  const nb = Number(peerProfile && peerProfile.population) || 0;
  const nu = Number(unionProfile && unionProfile.population) || 0;
  if (!na || !nb || !nu) throw httpError('画像或合并去重缺少总设备数，无法计算重叠', 502);

  // 包含—排斥：|A∩B| = |A| + |B| - |A∪B|
  const rawIntersection = na + nb - nu;
  const overlapDevices = Math.max(0, Math.min(Math.min(na, nb), Math.round(rawIntersection)));
  const warnings = [];
  if (rawIntersection < 0) warnings.push('合并去重数略大于两圈简单相加，已按 0 截断（请检查样本口径）');
  if (rawIntersection > Math.min(na, nb) + 1) warnings.push('交集计算值超过较小集合，已按较小集合截断（请核查任务口径）');

  const rateOfTarget = overlapDevices / na;
  const rateOfPeer = overlapDevices / nb;
  const jaccard = nu > 0 ? overlapDevices / nu : 0;
  const sim = profileSimilarity(targetProfile, peerProfile);
  const relation = classifyRelation(jaccard, sim.similarity, thresholds);

  const centerDistanceKm = haversineKm(target, peer);
  const dMeters = centerDistanceKm * 1000;
  const minCircleArea = Math.PI * Math.min(target.radius || 1500, peer.radius || 1500) ** 2;
  const circleOverlapShare = round(circleIntersectionAreaM2(target.radius || 1500, peer.radius || 1500, dMeters) / minCircleArea, 4);
  if (circleOverlapShare > 0.05) {
    warnings.push(`两个圆形采样区本身有约 ${(circleOverlapShare * 100).toFixed(1)}% 空间重叠，部分共同设备来自重叠区域`);
  }

  return {
    targetQuery: target.query,
    peerQuery: peer.query,
    peerAddress: peer.address,
    targetLocation: { lng: target.lng, lat: target.lat, radius: target.radius },
    peerLocation: { lng: peer.lng, lat: peer.lat, radius: peer.radius },
    targetPopulation: na,
    peerPopulation: nb,
    unionPopulation: nu,
    overlapDevices,
    rateOfTarget: round(rateOfTarget),
    rateOfPeer: round(rateOfPeer),
    jaccard: round(jaccard),
    targetOnlyDevices: na - overlapDevices,
    peerOnlyDevices: nb - overlapDevices,
    targetOnlyShare: round(1 - rateOfTarget),
    peerOnlyShare: round(1 - rateOfPeer),
    asymmetryPp: round((rateOfTarget - rateOfPeer) * 100, 1),
    centerDistanceKm,
    circleOverlapShare,
    ...sim,
    ...relation,
    warnings,
    peerProfile: publicProfile(peerProfile)
  };
}

/**
 * 公交门到门可达性分层（公共交通耗时优先，缺失时参考驾车；阈值公开：25 / 45 分钟）。
 */
function reachabilityFromCommute(commute) {
  const t = commute && Number.isFinite(Number(commute.transitMinutes)) ? Number(commute.transitMinutes) : null;
  const d = commute && Number.isFinite(Number(commute.driveMinutes)) ? Number(commute.driveMinutes) : null;
  const ref = t != null ? t : d;
  if (ref == null) {
    return { reachCode: 'unknown', reachTag: '通勤未获取', reachMeaning: '暂未取得中心间通勤耗时，请仅参考中心距离', referenceMinutes: null };
  }
  if (ref <= 25) {
    return {
      reachCode: 'near',
      reachTag: '近距可达（≤25分钟公交）',
      reachMeaning: '重叠更可能体现日常就近消费与贴身竞争',
      referenceMinutes: ref
    };
  }
  if (ref <= 45) {
    return {
      reachCode: 'mid',
      reachTag: '中距通勤（26–45分钟公交）',
      reachMeaning: d != null && d <= 18
        ? `公交门到门受步行接驳影响，驾车约 ${d} 分钟即可达，实际路网较便捷`
        : '重叠兼具日常出行与目的地吸引，需结合独有占比判断',
      referenceMinutes: ref
    };
  }
  return {
    reachCode: 'far',
    reachTag: '远距跨区（>45分钟公交）',
    reachMeaning: '中心间公交超 45 分钟仍有重叠，更可能是城市级活动/通勤人口重合，而非紧邻抢客',
    referenceMinutes: ref
  };
}

function commuteBrief(r) {
  const c = r.commute;
  if (!c || (c.transitMinutes == null && c.driveMinutes == null)) return 'MCP 通勤耗时暂未获取。';
  const t = c.transitMinutes != null ? `${c.transitMinutes} 分钟` : '—';
  const d = c.driveMinutes != null ? `${c.driveMinutes} 分钟` : '—';
  return `高德 MCP 实测中心间公交约 ${t}、驾车约 ${d}，可达性分层为「${r.reachTag || '未分层'}」。`;
}

function buildDeterministicNarrative(result) {
  const t = result.target;
  const rels = result.relations || [];
  if (!rels.length) return `${t.query}（${(t.population || 0).toLocaleString('zh-CN')} 设备）已完成画像，暂未获得对标商圈的合并去重结果。`;
  const parts = rels.map((r) => {
    return `与「${r.peerQuery}」相比，两圈去重后共同到访 ${r.overlapDevices.toLocaleString('zh-CN')} 台设备，重叠系数 ${(r.jaccard * 100).toFixed(1)}%；本目标设备中有 ${(r.rateOfTarget * 100).toFixed(1)}% 同期也出现在对方圈内（对方设备反向交叉率为 ${(r.rateOfPeer * 100).toFixed(1)}%），画像相似度 ${(r.similarity * 100).toFixed(1)}%，关系为「${r.name}」。${commuteBrief(r)}`;
  });
  return parts.join(' ') + ' 注：以上为统计期内跨圈共同到访与结构对比，不代表先后顺序或消费流失。';
}

async function resolveSpec(input, defaultRadius, fallbackCity) {
  const isObj = input && typeof input === 'object';
  const query = String((isObj ? input.query : input) || '').trim();
  const explicitCity = isObj && input.city ? String(input.city) : undefined;
  const queryCity = amap.extractCityHint(query);
  const city = explicitCity || (queryCity ? undefined : fallbackCity);
  const radius = isObj && Number.isFinite(Number(input.radius)) ? Number(input.radius) : defaultRadius;
  if (!query) throw httpError('区域名称不能为空', 400);

  const geo = await amap.geocode(query, city);
  const hasFixed = isObj && Number.isFinite(Number(input.lng)) && Number.isFinite(Number(input.lat));
  const anchor = hasFixed ? null : findCanonicalAnchor(query, geo, city);
  const lng = hasFixed ? Number(input.lng) : anchor ? anchor.lng : geo && geo.lng;
  const lat = hasFixed ? Number(input.lat) : anchor ? anchor.lat : geo && geo.lat;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    throw httpError(`无法解析区域：${query}（建议补充城市名）`, 404);
  }
  return {
    query,
    address: (geo && geo.formattedAddress) || query,
    lng,
    lat,
    radius,
    city: (geo && geo.city) || city || '',
    adcode: (geo && geo.adcode) || '',
    location: `${lng},${lat}`,
    landmark: geo
      ? { name: geo.formattedAddress, lng: geo.lng, lat: geo.lat, poiId: geo.poiId || '' }
      : { name: query, lng, lat, poiId: '' }
  };
}

function exactProfileKey(location, radius) {
  return `area-exact:${location}:${radius}`;
}

/**
 * 执行真实客源重叠分析（千舆 traffic-profile + crowd-profile + 本地确定性公式）。
 */
async function runCompetition({ target, peers, radius = 1500, thresholds, onUpdate, mcpClient } = {}) {
  const trace = [];
  const step = (name, tool, provider, params, status, ms, summary) => {
    const row = { name, tool, provider, params, status, ms, summary };
    const idx = trace.findIndex((t) => t.name === name);
    if (idx >= 0) trace[idx] = row;
    else trace.push(row);
    trace.sort((a, b) => COMP_STEP_ORDER.indexOf(a.name) - COMP_STEP_ORDER.indexOf(b.name));
    trace.forEach((t, i) => {
      t.step = i + 1;
    });
    if (typeof onUpdate === 'function') onUpdate(trace.map((t) => ({ ...t })), name);
  };

  const r = Math.min(5000, Math.max(500, Math.round(Number(radius) || 1500)));
  const peerInputs = (Array.isArray(peers) ? peers : []).slice(0, 2);
  if (!peerInputs.length) throw httpError('请至少提供 1 个对标商圈（最多 2 个）', 400);

  // 1. 解析锚点（有固定坐标则锁定固定坐标，保证命中缓存与分母一致）
  const t0 = Date.now();
  const targetSpec = await resolveSpec(target, r);
  const targetCity = targetSpec.city || undefined;
  const peerResolved = await Promise.all(
    peerInputs.map((p) =>
      resolveSpec(p, r, targetCity).then(
        (spec) => ({ ok: true, spec }),
        (err) => ({ ok: false, query: typeof p === 'string' ? p : (p && p.query) || '', error: err.message })
      )
    )
  );
  const failedPeers = peerResolved.filter((x) => !x.ok).map((x) => ({ query: x.query, error: x.error }));
  const validPeerSpecs = peerResolved.filter((x) => x.ok).map((x) => x.spec);
  if (!validPeerSpecs.length) throw httpError(`对标商圈均无法解析：${failedPeers.map((x) => x.query).join('、')}`, 404);

  step(
    '锚点解析',
    'place/text + geocode',
    'amap',
    { radius: r, count: validPeerSpecs.length + 1 },
    'ok',
    Date.now() - t0,
    `${targetSpec.query}（${targetSpec.lng.toFixed(5)}, ${targetSpec.lat.toFixed(5)}）及 ${validPeerSpecs.length} 个对标区域`
  );

  // 2. 目标 + 对标单点画像：严格按精确坐标字符串匹配缓存，保证与合并任务同分母
  const t1 = Date.now();
  const fetchStrictProfile = async (spec) => {
    const res = await qianyu.getAreaProfile({
      lng: spec.lng,
      lat: spec.lat,
      radius: spec.radius,
      venueId: exactProfileKey(spec.location, spec.radius),
      strictLocation: true
    });
    return res;
  };
  const [targetProfileRes, ...peerProfileResults] = await Promise.all([
    fetchStrictProfile(targetSpec),
    ...validPeerSpecs.map((spec) =>
      fetchStrictProfile(spec).then(
        (res) => ({ spec, res }),
        (err) => ({ spec, res: { available: false, note: err.message, statusCode: err.statusCode } })
      )
    )
  ]);
  if (!targetProfileRes.available) {
    throw httpError(`目标区域客群画像失败：${targetProfileRes.note}`, targetProfileRes.statusCode || 503);
  }

  const validPairs = [];
  for (const { spec, res } of peerProfileResults) {
    if (res && res.available) validPairs.push({ spec, profile: res.profile, profileCached: Boolean(res.cached) });
    else failedPeers.push({ query: spec.query, error: (res && res.note) || '客群画像不可用' });
  }

  const profileNotes = [
    `${targetSpec.query} ${targetProfileRes.profile.population} 设备${targetProfileRes.cached ? '（缓存）' : ''}`,
    ...validPairs.map((p) => `${p.spec.query} ${p.profile.population}${p.profileCached ? '（缓存）' : ''}`)
  ];
  step(
    '单点客群画像',
    'traffic-profile',
    'qianyu',
    { radius: r, strictLocation: true },
    validPairs.length ? 'ok' : 'error',
    Date.now() - t1,
    profileNotes.join('；')
  );

  // 3. 两两合并去重画像：并行提交（有缓存直接命中），单个失败不影响其他对标结果
  const t2 = Date.now();
  const unionResults = await Promise.all(
    validPairs.map((p) =>
      qianyu
        .getCrowdProfile({ locations: [{ location: targetSpec.location, radius: targetSpec.radius }, { location: p.spec.location, radius: p.spec.radius }] })
        .then((res) => ({ pair: p, res }))
        .catch((err) => ({ pair: p, res: { available: false, note: err.message, statusCode: err.statusCode } }))
    )
  );
  const unionsOk = unionResults.filter((u) => u.res && u.res.available);
  step(
    '两两合并去重',
    'crowd-profile',
    'qianyu',
    { pairs: validPairs.length, profileDate: process.env.QY_PROFILE_DATE || '20261217' },
    unionsOk.length ? 'ok' : 'error',
    Date.now() - t2,
    unionResults
      .map((u) => `${u.pair.spec.query}：${u.res.available ? `并集 ${u.res.profile.population} 设备${u.res.cached ? '（缓存）' : ''}` : u.res.note}`)
      .join('；')
  );

  // 4. 重叠与四象限测算
  const t3 = Date.now();
  const relations = [];
  for (const u of unionResults) {
    if (!u.res || !u.res.available) {
      failedPeers.push({ query: u.pair.spec.query, error: u.res ? u.res.note : '合并去重不可用', stage: 'crowd-profile' });
      continue;
    }
    const metrics = computePairMetrics({
      target: targetSpec,
      peer: u.pair.spec,
      targetProfile: targetProfileRes.profile,
      peerProfile: u.pair.profile,
      unionProfile: u.res.profile,
      thresholds
    });
    relations.push(metrics);
  }
  step(
    '重叠与关系测算',
    'inclusion-exclusion + TV-similarity',
    'local',
    { formula: 'overlap = N_A + N_B - N_union', thresholds: { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) } },
    relations.length ? 'ok' : 'skipped',
    Date.now() - t3,
    relations.length ? relations.map((r2) => `${r2.peerQuery} 重叠系数 ${(r2.jaccard * 100).toFixed(1)}%`).join('；') : '无有效对标结果'
  );

  // 4.5 MCP 通勤可达校验：实时公交/驾车路线耗时（只占基础 LBS 配额，不耗千舆积分）
  const tReach = Date.now();
  const commuteRows = await Promise.all(
    relations.map(async (rel) => {
      const spec = validPeerSpecs.find((s) => s.lng === rel.peerLocation.lng && s.lat === rel.peerLocation.lat);
      const commute = await fetchCommuteSummary(
        { lng: targetSpec.lng, lat: targetSpec.lat, city: targetSpec.city },
        { lng: rel.peerLocation.lng, lat: rel.peerLocation.lat, city: (spec && spec.city) || targetSpec.city },
        mcpClient
      );
      return { rel, commute };
    })
  );
  for (const { rel, commute } of commuteRows) {
    rel.commute = commute;
    Object.assign(rel, reachabilityFromCommute(commute));
  }
  const commuteOkCount = commuteRows.filter((x) => x.rel.referenceMinutes != null).length;
  step(
    '通勤可达校验',
    'maps_direction_transit_integrated / maps_direction_driving',
    'amap-mcp',
    { pairs: relations.length, source: 'amap-mcp' },
    commuteOkCount ? 'ok' : 'skipped',
    Date.now() - tReach,
    commuteRows.length ? commuteRows.map(({ rel }) => `${rel.peerQuery}：${commuteBrief(rel)}`).join('；') : '无有效对标'
  );

  const result = {
    mode: 'competition-overlap',
    profileDate: process.env.QY_PROFILE_DATE || '20261217',
    radius: r,
    thresholds: { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) },
    target: {
      query: targetSpec.query,
      address: targetSpec.address,
      lng: targetSpec.lng,
      lat: targetSpec.lat,
      radius: targetSpec.radius,
      city: targetSpec.city,
      adcode: targetSpec.adcode,
      ...publicProfile(targetProfileRes.profile)
    },
    relations,
    failedPeers,
    formulaNote: '重叠设备数 = N目标 + N对标 − N合并去重并集（包含—排斥，同一面积与半径、同一日期口径）；画像相似度 = 年龄分布与消费分布相似度的均值（1 − 全变差距离）。',
    metricNote: '交叉到访率表示统计期内到过 A 圈的设备中也到过 B 圈的比例，不区分先后顺序，不等于消费流失。设备数不等于人口数。',
    trace
  };
  result.narrative = buildDeterministicNarrative(result);

  // 5. MCP 分享地图与导航（可选失败降级，不影响核心指标）
  const t4 = Date.now();
  if (mcp.isConfigured()) {
    try {
      const points = [];
      if (targetSpec.landmark && targetSpec.landmark.poiId) points.push({ ...targetSpec.landmark, name: `目标·${targetSpec.query}` });
      for (const spec of validPeerSpecs) {
        if (spec.landmark && spec.landmark.poiId) points.push({ ...spec.landmark, name: `对标·${spec.query}` });
      }
      let share = null;
      if (points.length >= 2) share = await mcp.personalMap({ orgName: `${targetSpec.query}客源重叠对标图`, points });
      result.share = share;
      result.shareUrl = extractUrl(share);
      result.sharePointCount = points.length;
      try {
        const nav = await mcp.navi(targetSpec.lng, targetSpec.lat);
        result.naviSchema = nav && nav.raw ? nav.raw : null;
      } catch {
        result.naviSchema = null;
      }
      step('分享与导航', 'maps_schema_personal_map / navi', 'amap-mcp', { points: points.length }, share ? 'ok' : 'skipped', Date.now() - t4, share ? `已生成含 ${points.length} 个商圈点位的分享地图` : '点位不足，已跳过');
    } catch (err) {
      step('分享与导航', 'maps_schema_personal_map', 'amap-mcp', {}, 'skipped', Date.now() - t4, err.message);
    }
  } else {
    step('分享与导航', 'maps_schema_personal_map', 'amap-mcp', {}, 'skipped', 0, '未配置高德 Key');
  }
  result.naviUrl = `https://uri.amap.com/navigation?to=${targetSpec.lng},${targetSpec.lat},${encodeURIComponent(targetSpec.address)}&mode=car&policy=0&src=area-diagnosis&coordinate=gaode&callnative=0`;
  result.trace = trace;
  return result;
}

function extractUrl(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const s = value.trim();
    return /^(https?:\/\/|amapuri:\/\/)/.test(s) ? s : null;
  }
  if (typeof value === 'object') {
    for (const k of ['schemaUrl', 'url', 'link', 'raw']) {
      const u = extractUrl(value[k]);
      if (u) return u;
    }
  }
  return null;
}

module.exports = {
  DEFAULT_THRESHOLDS,
  COMP_STEP_ORDER,
  runCompetition,
  buildDeterministicNarrative,
  reachabilityFromCommute,
  computePairMetrics,
  profileSimilarity,
  distributionSimilarity,
  classifyRelation,
  circleIntersectionAreaM2,
  haversineKm,
  publicProfile
};
