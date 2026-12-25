'use strict';

/**
 * 预置演示案例：坐标与已缓存的千舆单点/合并结果严格一致，点击即算/秒开，不额外消耗千舆积分。
 */

const { runCompetition } = require('./overlap');
const store = require('./store');

const PRESETS = [
  {
    id: 'hqb-dual',
    label: '华强北 · 一对二对比',
    shortLabel: '华强北 vs 大运/会展',
    description: '目标华强北，同时对比会展中心与大运：一个近距同质高重叠，一个远距偏好分化',
    target: { query: '华强北', lng: 114.087405, lat: 22.543854 },
    peers: [
      { query: '深圳会展中心', lng: 114.059352, lat: 22.532423 },
      { query: '深圳大运中心', lng: 114.216285, lat: 22.695974 }
    ],
    radius: 1500
  },
  {
    id: 'dy-hqb',
    label: '大运 × 华强北',
    shortLabel: '大运 × 华强北',
    description: '中心相距约 21.5km 的非对称交叉到访：大运设备高比例覆盖华强北，但盘子更小',
    target: { query: '深圳大运中心', lng: 114.216285, lat: 22.695974 },
    peers: [{ query: '华强北', lng: 114.087405, lat: 22.543854 }],
    radius: 1500
  },
  {
    id: 'hz-hqb',
    label: '会展中心 × 华强北',
    shortLabel: '会展中心 × 华强北',
    description: '近距核心商圈反向视角：交叉到访率方向对调，重叠设备与重叠系数保持一致',
    target: { query: '深圳会展中心', lng: 114.059352, lat: 22.532423 },
    peers: [{ query: '华强北', lng: 114.087405, lat: 22.543854 }],
    radius: 1500
  },
  {
    id: 'bj-slt-cy',
    label: '北京跨城对标',
    shortLabel: '三里屯 × 朝阳大悦城',
    description: '跨城市验证：北京三里屯太古里与朝阳大悦城的年轻客群真实重叠（独立预跑快照）',
    target: { query: '北京三里屯太古里', lng: 116.45399, lat: 39.934871, city: '北京' },
    peers: [{ query: '朝阳大悦城', lng: 116.519009, lat: 39.924544, city: '北京' }],
    radius: 1500
  }
];

const resultCache = new Map();
const inflight = new Map();

async function getPresetResult(id, { save = true, forceRefresh = false } = {}) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return null;
  if (!forceRefresh) {
    if (resultCache.has(id)) {
      const cached = resultCache.get(id);
      if (!save || cached.id) return cached;
    }
    // 优先读取已经落盘的预置快照：纯本地读取，零外部请求、零千舆积分消耗
    for (const item of store.list()) {
      if (item.presetId !== id) continue;
      const rec = store.get(item.id);
      if (rec && rec.data && rec.data.mode === 'competition-overlap') {
        const d = { ...rec.data, id: rec.id, createdAt: rec.createdAt };
        resultCache.set(id, d);
        return d;
      }
    }
  }
  if (inflight.has(id)) return inflight.get(id);

  const p = (async () => {
    const result = await runCompetition({
      target: preset.target,
      peers: preset.peers,
      radius: preset.radius
    });
    if (save) {
      const saved = store.save(result, {
        mode: 'competition-overlap',
        presetId: id,
        address: result.target.address,
        query: `${result.target.query} × ${result.relations.map((r) => r.peerQuery).join('、')}`,
        radius: result.radius,
        population: result.target.population,
        peerQueries: result.relations.map((r) => r.peerQuery),
        topJaccard: result.relations[0] ? result.relations[0].jaccard : null
      });
      result.id = saved.id;
      result.createdAt = saved.createdAt;
    }
    resultCache.set(id, result);
    return result;
  })().finally(() => inflight.delete(id));

  inflight.set(id, p);
  return p;
}

function compactSummary(r, presetId) {
  return {
    id: r.id || null,
    presetId: presetId || null,
    profileDate: r.profileDate,
    radius: r.radius,
    target: { query: r.target.query, address: r.target.address, populationDevices: r.target.population },
    pairs: (r.relations || []).map((m) => ({
      peerQuery: m.peerQuery,
      overlapDevices: m.overlapDevices,
      targetCrossRatePct: Number((m.rateOfTarget * 100).toFixed(1)),
      peerCrossRatePct: Number((m.rateOfPeer * 100).toFixed(1)),
      jaccardPct: Number((m.jaccard * 100).toFixed(1)),
      similarityPct: Number((m.similarity * 100).toFixed(1)),
      relationName: m.name
    }))
  };
}

module.exports = { PRESETS, getPresetResult, compactSummary };
