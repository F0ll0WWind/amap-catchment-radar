'use strict';

/**
 * 商圈客源竞争分析 Agent（LongCat Function Calling）。
 *
 * 架构原则：
 * - 大模型负责理解任务、选择工具、组织解释与建议；所有数值由确定性工具计算。
 * - 最终回答中的百分比会经过服务端核验，发现编造/算错时自动要求模型修正一次；
 *   仍不一致则切换为确定性摘要，保证评委看到的数字有出处。
 * - 模型服务异常时降级为本地规则解析地址并继续调用真实千舆去重计算，不让现场演示瘫痪。
 */

const defaultLlm = require('./llm');
const defaultOverlap = require('./overlap');
const defaultPresets = require('./presets');
const defaultAmap = require('./amap');
const defaultStore = require('./store');
const defaultMcpBridge = require('./mcp-bridge');

const AGENT_SYSTEM_PROMPT = `你是「商圈客源竞争分析 Agent」，帮助商圈招商与运营团队判断两个或多个商圈之间的真实客群重叠与竞争关系。

【数据与算法口径（必须严格遵守）】
1. 底层数据来自高德千舆 traffic-profile（单点客群画像）与 crowd-profile（多地点合并去重画像），以及高德 POI。每个区域使用圆形采样半径（默认 1500 米）与固定统计日期。
2. 核心公式：重叠设备数 = N_A + N_B − N_并集（包含—排斥，真实去重）。工具已直接返回重叠设备数、交叉到访率、重叠系数 Jaccard、独有客群占比和画像相似度。
3. 你只能使用这些名称：共同到访设备数、交叉到访率（A 客群同期也到 B）、重叠系数（Jaccard）、独有客群占比、画像相似度、竞争关系类型。
4. 严禁说成“留存率、流失率、人群迁移方向、钱流到别处、消费额损失”。交叉到访率是同日跨圈共同到访，不区分先后顺序。设备数不等于人口数。表达两个交叉率差异时说“交叉率高于反向交叉率”，避免用“单向依赖、流进/流出”等暗示迁移方向的词。

【工具使用纪律】
1. 地名含糊（例如只说“三里屯”“万达”看不出城市）时，先用 resolve_place 核实，或直接追问城市，不要盲目提交耗时上千舆任务。
2. 用户要求分析新的目标+对标、更换半径、更换对标、或改阈值时，必须调用 analyze_overlap 真实计算。不要在对话里自己编坐标或自己拿两个百分比相除。
3. list_examples 只用于用户询问“有什么示例/看看现成案例”或纯闲聊引入，绝不能拿预置案例冒充用户刚指定的新商圈结果。
4. 用户只是针对上一轮已有工具结果追问（如“哪个重叠系数更高？”），直接依据工具返回数字回答，不必重复调用千舆花钱。
5. 你的工具箱里同时包含本地测算工具和【高德 MCP 实时工具】（工具名以 maps_ 开头，直接走高德 MCP Server 调用）：如 maps_direction_transit_integrated（公交地铁）、maps_direction_driving（驾车）、maps_distance（距离测量）、maps_around_search（周边 POI 搜索）。
6. 当用户问通勤要多久、怎么走、距离多远、周边有什么，或要求“直接调用 MCP 工具”，你必须调用对应的 maps_ 开头 MCP 工具获取实时结果，不得拿直线距离冒充通勤耗时。坐标格式为 "经度,纬度"，公交地铁工具 city 与 cityd 必填（同城传相同城市名如 "深圳"）。
7. 可达性分层以核心结果里的 reachTag 为准（公交门到门 ≤25 / 26–45 / >45 分钟）。如果 analyze_overlap 已返回 transitMinutes / driveMinutes，直接引用这两个数字和 reachTag，不要再次调用 maps_direction_* 查询同一对商圈；如果用户明确要求实时复核，才可调用 MCP，并说明“实时路况可能与看板快照有分钟级差异”。不要只凭驾车时间把中距通勤改口成近距。maps_around_search 会消耗基础搜索配额，非必要不重复调用。

【输出风格】
中文、简洁、结论先行，控制在 350 字以内：
- 第一句直接给判断（谁和谁重叠高/低，属于什么关系）。
- 2–4 条要点引用工具返回的关键数字（直接用工具给的 xxxPct 数值加 %，不要自己改算）。
- 2–3 条面向招商/运营的具体建议（参考关系类型与 strategyHint，若需要周边业态证据可调 get_poi_supply）。
- 最后一句简短口径提醒（共同到访不等于先后迁移或消费流失）。`;

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'resolve_place',
      description: '核实一个地名/商圈对应的经纬度、城市和匹配级别，用于消除地名歧义。不消耗千舆积分。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '地名或商圈关键词' },
          city: { type: 'string', description: '可选限定城市，如 北京、深圳' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_examples',
      description: '获取系统已预置的真实去重案例摘要（命中本地缓存，速度快、不花积分）。仅在用户询问现成案例时使用。',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'analyze_overlap',
      description: '对目标商圈与1–2个对标商圈执行真实千舆客群画像+合并去重+重叠计算。可指定半径与关系分档阈值。结果会持久化并可在前端看板展示。',
      parameters: {
        type: 'object',
        properties: {
          targetQuery: { type: 'string', description: '目标商圈或地标（尽量带城市，如“深圳华强北”）' },
          peerQueries: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 2,
            description: '1–2 个对标商圈'
          },
          radius: { type: 'number', description: '圆形采样半径（米），500–5000，默认 1500' },
          highJaccard: { type: 'number', description: '可选：高重叠阈值，默认 0.4' },
          midJaccard: { type: 'number', description: '可选：中重叠阈值，默认 0.2' },
          highSimilarity: { type: 'number', description: '可选：高画像相似度阈值，默认 0.95' }
        },
        required: ['targetQuery', 'peerQueries']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_poi_supply',
      description: '查询一个地点周边 6 个主要业态的高德 POI 数量与部分代表商户名称，为招商/业态建议提供真实供给证据。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '地点名称' },
          radius: { type: 'number', description: '搜索半径（米），默认 1500' }
        },
        required: ['query']
      }
    }
  }
];

const sessions = new Map();
const MAX_SESSIONS = 60;
const SESSION_TTL = 2 * 60 * 60 * 1000;

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function getSession(sessionId) {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.updatedAt > SESSION_TTL) sessions.delete(id);
  }
  if (sessionId && sessions.has(sessionId)) return sessions.get(sessionId);
  const id = sessionId && /^[a-z0-9-]{6,64}$/i.test(sessionId) ? sessionId : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const s = { id, messages: [{ role: 'system', content: AGENT_SYSTEM_PROMPT }], factSheets: [], lastAnalysis: null, updatedAt: now };
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (oldest) sessions.delete(oldest.id);
  }
  sessions.set(id, s);
  return s;
}

/** 裁剪历史时保证不从孤立的 tool 消息开始，避免破坏 tool_calls 配对协议 */
function pruneMessages(messages) {
  if (messages.length <= 20) return messages;
  let start = messages.length - 18;
  while (start < messages.length && messages[start].role !== 'user') start += 1;
  if (start >= messages.length) start = messages.length - 6;
  while (start > 1 && messages[start].role === 'tool') start += 1;
  return [messages[0], ...messages.slice(start)];
}

function compactAnalysisForLlm(result, analysisId) {
  const toPct = (v) => Number(((Number(v) || 0) * 100).toFixed(1));
  const topObj = (obj, n = 3) =>
    Object.entries(obj || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([name, share]) => `${name} ${toPct(share)}%`);

  const fact = {
    analysisId: analysisId || result.id || null,
    profileDate: result.profileDate,
    radiusMeters: result.radius,
    target: {
      query: result.target.query,
      address: result.target.address,
      location: `${result.target.lng},${result.target.lat}`,
      city: result.target.city || '',
      populationDevices: result.target.population,
      hasCarPct: toPct(result.target.hasCar),
      topConsumption: topObj(result.target.consumption, 2),
      topAge: topObj(result.target.ageBuckets, 3),
      topResidentBizAreas: (result.target.topResident || []).slice(0, 3).map((x) => `${x.name} ${toPct(x.share)}%`)
    },
    pairs: (result.relations || []).map((m) => ({
      peerQuery: m.peerQuery,
      peerLocation: `${m.peerLocation.lng},${m.peerLocation.lat}`,
      centerDistanceKm: m.centerDistanceKm,
      transitMinutes: m.commute ? m.commute.transitMinutes : null,
      driveMinutes: m.commute ? m.commute.driveMinutes : null,
      transitWalkMeters: m.commute ? m.commute.transitWalkMeters : null,
      reachTag: m.reachTag || null,
      reachMeaning: m.reachMeaning || null,
      circleOverlapPct: toPct(m.circleOverlapShare),
      targetPopulationDevices: m.targetPopulation,
      peerPopulationDevices: m.peerPopulation,
      unionPopulationDevices: m.unionPopulation,
      overlapDevices: m.overlapDevices,
      targetCrossRatePct: toPct(m.rateOfTarget),
      peerCrossRatePct: toPct(m.rateOfPeer),
      jaccardPct: toPct(m.jaccard),
      targetOnlyDevices: m.targetOnlyDevices,
      targetOnlySharePct: toPct(m.targetOnlyShare),
      peerOnlySharePct: toPct(m.peerOnlyShare),
      asymmetryPp: m.asymmetryPp,
      ageSimilarityPct: toPct(m.ageSimilarity),
      consumptionSimilarityPct: toPct(m.consumptionSimilarity),
      profileSimilarityPct: toPct(m.similarity),
      relationName: m.name,
      strategyHint: m.strategyHint,
      warnings: m.warnings
    })),
    failedPeers: result.failedPeers || [],
    metricNote: result.metricNote
  };
  return fact;
}

function collectAllowedPctValues(factSheets) {
  const allowed = new Set();
  const add = (v) => {
    if (!Number.isFinite(v) || v < -1 || v > 100) return;
    allowed.add(Number(v.toFixed(1)));
    allowed.add(Number(v.toFixed(2)));
    allowed.add(Math.round(v));
  };
  const walk = (node, keyHint = '') => {
    if (node == null) return;
    if (typeof node === 'number') {
      if (/Pct$|Pp$|Share$|Similarity$/i.test(keyHint)) add(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === 'string' && /([\d.]+)%/.test(item)) {
          const m = item.match(/([\d.]+)%/);
          if (m) add(Number(m[1]));
        } else walk(item, keyHint);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, k);
      return;
    }
    if (typeof node === 'string') {
      const re = /([\d.]+)%/g;
      let m;
      while ((m = re.exec(node))) add(Number(m[1]));
    }
  };
  for (const f of factSheets || []) walk(f);
  // 常用边界通用词不做误判限制
  allowed.add(100);
  allowed.add(0);
  return [...allowed];
}

function auditReplyNumbers(reply, factSheets) {
  const text = String(reply || '');
  const allowed = collectAllowedPctValues(factSheets);
  const re = /(\d+(?:\.\d+)?)\s*%/g;
  const invalid = [];
  let checked = 0;
  let m;
  while ((m = re.exec(text))) {
    const v = Number(m[1]);
    checked += 1;
    const ok = allowed.some((a) => Math.abs(a - v) <= 0.65);
    if (!ok) invalid.push(v);
  }
  return { ok: invalid.length === 0, invalidNumbers: invalid, checkedCount: checked };
}

function cleanReplyText(text) {
  let s = String(text || '');
  while (s.length) {
    if (s.startsWith('/n') || s.startsWith('\\n')) s = s.slice(2);
    else if (s[0] === '/' || s[0] === '\\' || /\s/.test(s[0])) s = s.slice(1);
    else break;
  }
  return s.trim();
}

function saveCompetitionResult(result, store) {
  const label = `${result.target.query} × ${result.relations.map((r) => r.peerQuery).join('、')}`;
  const saved = store.save(result, {
    mode: 'competition-overlap',
    address: result.target.address,
    query: label,
    radius: result.radius,
    population: result.target.population,
    peerQueries: result.relations.map((r) => r.peerQuery),
    topJaccard: result.relations[0] ? result.relations[0].jaccard : null
  });
  result.id = saved.id;
  result.createdAt = saved.createdAt;
  return saved;
}

async function executeTool(name, args, ctx, deps) {
  const mcpBridge = deps.mcpBridge || defaultMcpBridge;
  if (mcpBridge.MCP_AGENT_NAMES.includes(name)) {
    return mcpBridge.runAgentMcpTool(name, args, ctx, deps.mcpClient);
  }
  const amap = deps.amap || defaultAmap;
  if (name === 'resolve_place') {
    const g = await amap.geocode(args.query, args.city || undefined);
    if (!g) return { found: false, query: args.query };
    return { found: true, query: args.query, address: g.formattedAddress, city: g.city, district: g.district, lng: g.lng, lat: g.lat, level: g.level };
  }
  if (name === 'list_examples') {
    const presets = deps.presets || defaultPresets;
    const list = [];
    for (const p of presets.PRESETS) {
      try {
        const r = await presets.getPresetResult(p.id, { save: true });
        list.push({ presetId: p.id, label: p.label, description: p.description, ...presets.compactSummary(r, p.id) });
      } catch (err) {
        list.push({ presetId: p.id, label: p.label, error: err.message });
      }
    }
    return { examples: list, note: '这些只是现成预置案例，用户指定新商圈时必须调用 analyze_overlap 重新算。' };
  }
  if (name === 'analyze_overlap') {
    const radius = Math.min(5000, Math.max(500, Math.round(Number(args.radius) || 1500)));
    const thresholds = {};
    for (const k of ['highJaccard', 'midJaccard', 'highSimilarity']) {
      if (args[k] != null && Number.isFinite(Number(args[k]))) thresholds[k] = Number(args[k]);
    }
    const peers = (Array.isArray(args.peerQueries) ? args.peerQueries : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 2);
    if (!args.targetQuery || !peers.length) throw httpError('analyze_overlap 需要 targetQuery 和至少 1 个 peerQueries', 400);

    const runFn = deps.runCompetition || defaultOverlap.runCompetition;
    const result = await runFn({ target: args.targetQuery, peers, radius, thresholds: Object.keys(thresholds).length ? thresholds : undefined, mcpClient: deps.mcpClient });
    saveCompetitionResult(result, deps.store || defaultStore);
    ctx.latestAnalysis = result;
    ctx.session.lastAnalysis = result;
    const fact = compactAnalysisForLlm(result, result.id);
    ctx.session.factSheets.push(fact);
    if (ctx.session.factSheets.length > 6) ctx.session.factSheets.shift();
    ctx.factSheets.push(fact);
    return fact;
  }
  if (name === 'get_poi_supply') {
    const g = await amap.geocode(args.query, undefined);
    if (!g) return { found: false, query: args.query };
    const radius = Math.min(3000, Math.max(500, Math.round(Number(args.radius) || 1500)));
    const cats = [
      { key: '餐饮', code: '050000' },
      { key: '购物零售', code: '060000' },
      { key: '体育休闲', code: '080000' },
      { key: '生活服务', code: '070000' },
      { key: '医疗保健', code: '090000' },
      { key: '住宿', code: '100000' }
    ];
    const out = [];
    for (const c of cats) {
      try {
        const data = await amap.get('/v3/place/around', {
          location: `${g.lng},${g.lat}`,
          radius,
          types: c.code,
          offset: 5,
          page: 1,
          extensions: 'base'
        });
        out.push({
          category: c.key,
          count: Number(data.count) || 0,
          sampleNames: (data.pois || []).slice(0, 4).map((p) => p.name)
        });
      } catch (err) {
        out.push({ category: c.key, error: err.message });
      }
    }
    return { query: args.query, address: g.formattedAddress, radius, categories: out, note: 'count 单类上限 600，仅作供给密度参考。' };
  }
  throw new Error(`未知工具：${name}`);
}

function summarizeToolResult(name, result) {
  if (!result) return '无返回';
  if (result.error) return result.error;
  if (name === 'resolve_place') return result.found ? `${result.address}（${result.lng}, ${result.lat}）` : '未找到地点';
  if (name === 'list_examples') return `返回 ${(result.examples || []).length} 个预置案例`;
  if (name === 'analyze_overlap') {
    return `${result.target.query} 对比 ${(result.pairs || []).map((p) => `${p.peerQuery}（重叠系数 ${p.jaccardPct}%）`).join('、')}`;
  }
  if (name === 'get_poi_supply') return `${result.address || result.query}：返回 ${(result.categories || []).length} 类供给`;
  if (String(name).startsWith('maps_')) {
    if (result.fastest && result.fastest.durationMin != null) {
      const extra = result.transitWalkMeters ? '' : result.fastest.walkingMeters != null ? `，步行 ${result.fastest.walkingMeters}m` : '';
      return `高德 MCP 最快方案约 ${result.fastest.durationMin} 分钟（${result.fastest.routeDistanceKm != null ? result.fastest.routeDistanceKm + 'km' : ''}）${extra}${result.cacheHit ? '，命中缓存' : ''}`;
    }
    if (Array.isArray(result.pois)) return `高德 MCP 返回 ${result.pois.length} 个 POI${result.cacheHit ? '（缓存）' : ''}`;
    if (Array.isArray(result.distances)) return `高德 MCP 测距返回 ${result.distances.length} 组结果`;
  }
  return '完成';
}

function parseIntentFallback(message) {
  const text = String(message || '').trim();
  let radius = 1500;
  const kmMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:km|公里|千米)/i);
  if (kmMatch) radius = Math.round(Number(kmMatch[1]) * 1000);
  else {
    const rMatch = text.match(/半径\s*(\d{3,4})\s*(?:m|米)?/);
    if (rMatch) radius = Number(rMatch[1]);
  }
  radius = Math.min(5000, Math.max(500, radius));

  const parts = text
    .replace(/^(请|帮我|帮忙|麻烦)?\s*(分析一下|分析|测算一下|测算|对比一下|对比|比较一下|比较)?\s*[:：，,\s]*/, '')
    .split(/\s*(?:对比|和|与|跟|vs|VS|、|,|，|;|；)\s*/)
    .map((s) =>
      s
        .replace(/的?(客源|客群)?(重叠|重叠率|竞争|情况|分析|怎么样).*$/g, '')
        .replace(/半径.*$/g, '')
        .trim()
    )
    .filter((s) => s.length >= 2 && s.length <= 30 && !/^(半径|公里|km|如果|改成|多少|哪个)/i.test(s));

  const unique = [...new Set(parts)];
  if (unique.length < 2) return null;
  return { target: unique[0], peers: unique.slice(1, 3), radius };
}

/**
 * 执行一轮 Agent 对话（供异步任务调用）。
 */
async function runAgentTurn({ sessionId, message, onEvent } = {}, deps = {}) {
  const llm = deps.llm || defaultLlm;
  const store = deps.store || defaultStore;
  const session = getSession(sessionId);
  session.messages.push({ role: 'user', content: String(message || '').trim() });
  session.updatedAt = Date.now();

  const ctx = { session, latestAnalysis: session.lastAnalysis, factSheets: [] };
  const trace = [];
  const pushStep = (name, tool, provider, params, status, ms, summary) => {
    trace.push({ step: trace.length + 1, name, tool, provider, params, status, ms, summary });
    if (onEvent) onEvent({ trace: trace.slice(), currentStep: name, analysis: ctx.latestAnalysis });
  };
  const notifyCurrent = (label) => {
    if (onEvent) onEvent({ trace: trace.slice(), currentStep: label, analysis: ctx.latestAnalysis });
  };

  let finalText = '';
  let aiMode = 'longcat-tool-agent';
  let replyAudit = 'not-run';

  if (llm.isConfigured()) {
    try {
      const bridge = deps.mcpBridge || defaultMcpBridge;
      const mcpToolDefs = await bridge.getAgentMcpToolDefinitions(deps.mcpClient).catch(() => []);
      const toolsForTurn = [...AGENT_TOOLS, ...mcpToolDefs];
      for (let turn = 0; turn < 6; turn += 1) {
        notifyCurrent(turn === 0 ? 'LongCat 正在理解任务并规划工具' : 'LongCat 正在根据工具结果推理下一步');
        const t0 = Date.now();
        const res = await llm.chat({ messages: pruneMessages(session.messages), tools: toolsForTurn, maxTokens: 1800, timeoutMs: 90000 });
        const msg = res.message || {};
        const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        const assistantMsg = { role: 'assistant', content: msg.content || '' };
        if (calls.length) assistantMsg.tool_calls = calls;
        session.messages.push(assistantMsg);

        if (!calls.length) {
          finalText = cleanReplyText(msg.content);
          pushStep(`AI 推理第 ${turn + 1} 轮`, 'LongCat-2.5', 'llm', { finishReason: res.finishReason }, 'ok', Date.now() - t0, `生成结论（${finalText.length} 字）`);
          break;
        }

        pushStep(`AI 推理第 ${turn + 1} 轮`, 'LongCat-2.5', 'llm', { finishReason: res.finishReason }, 'ok', Date.now() - t0, `选择调用 ${calls.map((c) => c.function && c.function.name).join('、')}`);

        for (const tc of calls) {
          const toolName = tc.function && tc.function.name;
          let args = {};
          try {
            args = JSON.parse((tc.function && tc.function.arguments) || '{}');
          } catch {
            args = {};
          }
          const labelMap = {
            resolve_place: '核实商圈坐标（Web API）',
            list_examples: '读取预置案例',
            analyze_overlap: '真实去重重叠与通勤测算',
            get_poi_supply: '周边业态供给查询（Web API）',
            ...bridge.MCP_LABELS
          };
          const isMcpTool = bridge.MCP_AGENT_NAMES.includes(toolName);
          const label = labelMap[toolName] || toolName;
          notifyCurrent(`正在调用${isMcpTool ? '高德 MCP' : '工具'}：${label}`);
          const ts = Date.now();
          let toolResult;
          let status = 'ok';
          try {
            toolResult = await executeTool(toolName, args, ctx, deps);
          } catch (err) {
            toolResult = { error: err.message };
            status = 'error';
          }
          const provider = isMcpTool ? 'amap-mcp' : toolName === 'analyze_overlap' ? 'qianyu+local' : toolName === 'get_poi_supply' || toolName === 'resolve_place' ? 'amap' : 'local';
          pushStep(label, toolName, provider, args, status, Date.now() - ts, summarizeToolResult(toolName, toolResult));
          session.messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(toolResult).slice(0, 14000)
          });
        }
      }

      if (!finalText) {
        finalText = ctx.latestAnalysis ? ctx.latestAnalysis.narrative : '本轮已完成工具调用，请查看下方结构化指标看板。';
      }

      // 数字核验：若出现工具中不存在的百分比，要求模型修正一次；仍不通过则回退确定性摘要
      let audit = auditReplyNumbers(finalText, ctx.factSheets.length ? ctx.factSheets : session.factSheets.slice(-3));
      if (audit.ok) {
        replyAudit = 'passed';
      } else {
        const fixMsgs = [
          ...session.messages,
          {
            role: 'user',
            content: `系统核验：你的回答中这些百分比与工具返回不一致：[${audit.invalidNumbers.join('、')}%]。请严格使用工具返回的 xxxPct 数值重新输出简洁结论（350 字内），不要引入新数字。`
          }
        ];
        try {
          const fix = await llm.chat({ messages: fixMsgs, maxTokens: 1600, timeoutMs: 90000 });
          const retryText = String((fix.message && fix.message.content) || '').trim();
          const audit2 = auditReplyNumbers(retryText, ctx.factSheets.length ? ctx.factSheets : session.factSheets.slice(-3));
          if (audit2.ok && retryText) {
            finalText = retryText;
            replyAudit = 'passed-after-retry';
          } else {
            finalText = ctx.latestAnalysis ? ctx.latestAnalysis.narrative : finalText;
            replyAudit = 'fallback-deterministic';
          }
        } catch {
          finalText = ctx.latestAnalysis ? ctx.latestAnalysis.narrative : finalText;
          replyAudit = 'fallback-deterministic';
        }
      }

      // 更新会话最后一条 assistant 内容为最终展示文本，保证后续追问上下文一致
      finalText = cleanReplyText(finalText);
      for (let i = session.messages.length - 1; i >= 0; i -= 1) {
        if (session.messages[i].role === 'assistant') {
          session.messages[i].content = finalText;
          break;
        }
      }
      session.messages = pruneMessages(session.messages);
      session.updatedAt = Date.now();
      return {
        sessionId: session.id,
        reply: finalText,
        analysis: ctx.latestAnalysis,
        meta: { aiMode, replyAudit }
      };
    } catch (err) {
      pushStep('大模型异常降级', 'rule-fallback', 'local', {}, 'skipped', 0, `模型调用异常：${err.message}，启用本地规则兜底`);
    }
  } else {
    pushStep('未配置大模型', 'rule-fallback', 'local', {}, 'skipped', 0, '未配置 LONGCAT_API_KEY，使用本地规则解析');
  }

  // 兜底：规则抽取“目标 对比 对标”并真实调用 runCompetition，保证现场仍有真实结果
  const intent = parseIntentFallback(message);
  if (intent) {
    const ts = Date.now();
    const runFn = deps.runCompetition || defaultOverlap.runCompetition;
    const result = await runFn({ target: intent.target, peers: intent.peers, radius: intent.radius });
    saveCompetitionResult(result, store);
    pushStep('规则兜底真实测算', 'traffic-profile + crowd-profile', 'qianyu', { target: intent.target, peers: intent.peers, radius: intent.radius }, 'ok', Date.now() - ts, result.narrative.slice(0, 90));
    session.lastAnalysis = result;
    session.messages.push({ role: 'assistant', content: result.narrative });
    return {
      sessionId: session.id,
      reply: `（大模型暂不可用或输入为明确对比格式，已自动走确定性流程完成真实千舆去重计算）\n\n${result.narrative}`,
      analysis: result,
      meta: { aiMode: 'fallback-rule', replyAudit: 'deterministic' }
    };
  }

  return {
    sessionId: session.id,
    reply: '大模型暂时连接失败。你可以直接按「目标商圈 对比 对标商圈」的格式提问（例如：华强北 对比 深圳会展中心），我会用本地规则直接完成真实去重计算。',
    analysis: ctx.latestAnalysis,
    meta: { aiMode: 'fallback-guide', replyAudit: 'none' }
  };
}

module.exports = {
  AGENT_TOOLS,
  AGENT_SYSTEM_PROMPT,
  runAgentTurn,
  auditReplyNumbers,
  compactAnalysisForLlm,
  parseIntentFallback,
  pruneMessages
};
