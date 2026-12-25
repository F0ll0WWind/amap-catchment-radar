'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  computePairMetrics,
  classifyRelation,
  distributionSimilarity,
  profileSimilarity,
  circleIntersectionAreaM2,
  haversineKm
} = require('../server/overlap');
const qianyu = require('../server/qianyu');
const { auditReplyNumbers, parseIntentFallback, pruneMessages, runAgentTurn, compactAnalysisForLlm } = require('../server/agent');

test('分布相似度与综合画像相似度边界正确', () => {
  assert.equal(distributionSimilarity({ a: 0.5, b: 0.5 }, { a: 0.5, b: 0.5 }), 1);
  assert.equal(distributionSimilarity({ a: 1 }, { b: 1 }), 0);
  const s = profileSimilarity({ ageBuckets: { a: 1 }, consumption: { x: 1 } }, { ageBuckets: { a: 1 }, consumption: { x: 1 } });
  assert.equal(s.similarity, 1);
});

test('圆几何相交面积与球面距离计算正确', () => {
  assert.equal(circleIntersectionAreaM2(1500, 1500, 4000), 0);
  assert.ok(Math.abs(circleIntersectionAreaM2(1500, 1500, 0) - Math.PI * 1500 * 1500) < 1);
  const partial = circleIntersectionAreaM2(1500, 1500, 1500);
  assert.ok(partial > 0 && partial < Math.PI * 1500 * 1500);
  const d = haversineKm({ lng: 114.0, lat: 22.5 }, { lng: 114.01, lat: 22.5 });
  assert.ok(d > 1 && d < 1.2, `distance=${d}`);
});

test('包含—排斥重叠公式与双向交叉率精确计算', () => {
  const m = computePairMetrics({
    target: { query: 'A', lng: 116.4, lat: 39.9, radius: 1500 },
    peer: { query: 'B', lng: 116.5, lat: 39.9, radius: 1500 },
    targetProfile: { population: 1000, ageBuckets: { '19-24岁': 1 }, consumption: { 等级4: 1 } },
    peerProfile: { population: 2000, ageBuckets: { '19-24岁': 1 }, consumption: { 等级4: 1 } },
    unionProfile: { population: 2400 }
  });
  assert.equal(m.overlapDevices, 600);
  assert.equal(m.rateOfTarget, 0.6);
  assert.equal(m.rateOfPeer, 0.3);
  assert.equal(m.jaccard, 0.25);
  assert.equal(m.targetOnlyDevices, 400);
  assert.equal(m.circleOverlapShare, 0);
});

test('包含—排斥异常值安全截断并给出提示', () => {
  const m = computePairMetrics({
    target: { query: 'A', lng: 116.4, lat: 39.9, radius: 1500 },
    peer: { query: 'B', lng: 116.41, lat: 39.9, radius: 1500 },
    targetProfile: { population: 100 },
    peerProfile: { population: 100 },
    unionProfile: { population: 250 }
  });
  assert.equal(m.overlapDevices, 0);
  assert.ok(m.warnings.length > 0);
});

test('关系分档覆盖全部六种组合且支持阈值覆盖', () => {
  const cases = [
    [0.5, 0.98, 'head_on'],
    [0.3, 0.98, 'close_similar'],
    [0.1, 0.98, 'untapped_similar'],
    [0.5, 0.8, 'high_shared_diff'],
    [0.3, 0.8, 'shared_different'],
    [0.1, 0.8, 'weak_link']
  ];
  for (const [j, sim, code] of cases) assert.equal(classifyRelation(j, sim).code, code);
  assert.equal(classifyRelation(0.351, 0.97).code, 'close_similar');
  assert.equal(classifyRelation(0.351, 0.97, { highJaccard: 0.3 }).code, 'head_on');
});

test('千舆画像解析器正确处理百分比串、括号商圈与对象字段', () => {
  const p = qianyu.parseProfile({
    总览: { 总设备数: '291867' },
    年龄: { '25-29岁占比': '0.36', '30-34岁占比': '0.10' },
    消费水平: { 等级4占比: '0.6666', 等级3占比: '0.2' },
    常驻商圈: { '常驻商圈占比': '大运(B0HGJSIXKC):57.64%,横岗(B00141K0M9):5.94%' }
  });
  assert.equal(p.population, 291867);
  assert.equal(p.ageBuckets['25-29岁'], 0.36);
  assert.equal(p.consumption['等级4'], 0.6666);
  assert.equal(p.residentBizAreas['大运(B0HGJSIXKC)'], 0.5764);
});

test('千舆缓存按数据日期隔离且兼容默认日期旧缓存', () => {
  const now = Date.now();
  const legacy = { at: now - 3600 * 1000 };
  const other = { at: now - 3600 * 1000, profileDate: '20261220' };
  assert.equal(qianyu.isCacheEntryUsable(legacy, now, 30 * 86400 * 1000, '20261217'), true);
  assert.equal(qianyu.isCacheEntryUsable(legacy, now, 30 * 86400 * 1000, '20261220'), false);
  assert.equal(qianyu.isCacheEntryUsable(other, now, 30 * 86400 * 1000, '20261220'), true);
  assert.equal(qianyu.isCacheEntryUsable(legacy, now + 40 * 86400 * 1000, 30 * 86400 * 1000, '20261217'), false);
});

test('合并去重缓存键与地点顺序无关、与半径相关', () => {
  const a = { lng: 114.1, lat: 22.5, radius: 1500 };
  const b = { lng: 114.2, lat: 22.6, radius: 1500 };
  assert.equal(qianyu.crowdCacheKey([a, b], '20261217'), qianyu.crowdCacheKey([b, a], '20261217'));
  assert.notEqual(
    qianyu.crowdCacheKey([a, b], '20261217'),
    qianyu.crowdCacheKey([a, { ...b, radius: 3000 }], '20261217')
  );
});

test('地址解析优先选兴趣点而非公交站，且显式城市才限定 citylimit', async () => {
  const amap = require('../server/amap');
  const oldFetch = global.fetch;
  const oldKey = process.env.AMAP_WEB_KEY;
  const urls = [];
  process.env.AMAP_WEB_KEY = 'unit-test-key';
  global.fetch = async (url) => {
    urls.push(String(url));
    return {
      ok: true,
      json: async () => ({
        status: '1',
        pois: [
          { id: 'BUS', name: '大运中心公交站', typecode: '150700', location: '114.21,22.69', adcode: '440307', cityname: '深圳市' },
          { id: 'POI', name: '深圳大运中心', typecode: '060100', location: '114.216285,22.695974', adcode: '440307', cityname: '深圳市', adname: '龙岗区' }
        ]
      })
    };
  };
  try {
    const stamp = Date.now();
    const g1 = await amap.geocode('测试地标' + stamp);
    const g2 = await amap.geocode('深圳大运中心' + stamp);
    const g3 = await amap.geocode('三里屯', '北京');
    assert.equal(g1.poiId, 'POI');
    const u0 = new URL(urls[0]);
    const u1 = new URL(urls[1]);
    const u2 = new URL(urls[2]);
    assert.equal(u0.searchParams.has('city'), false);
    assert.equal(u1.searchParams.get('city'), '深圳');
    assert.equal(u2.searchParams.get('city'), '北京');
    assert.equal(u2.searchParams.get('citylimit'), 'true');
    assert.notEqual(u0.searchParams.get('city'), 'undefined');
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.AMAP_WEB_KEY;
    else process.env.AMAP_WEB_KEY = oldKey;
  }
});

test('AI 回答百分比核验放行真实值并拦截编造值', () => {
  const facts = [{ pairs: [{ jaccardPct: 44.6, targetCrossRatePct: 68.8, profileSimilarityPct: 98 }] }];
  assert.equal(auditReplyNumbers('重叠系数 44.6%，交叉率约 69%，相似度 98%。', facts).ok, true);
  const bad = auditReplyNumbers('重叠系数高达 88.8%。', facts);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.invalidNumbers, [88.8]);
});

test('本地规则解析与多轮消息裁剪保持 tool 消息配对', () => {
  const intent = parseIntentFallback('帮我对比 华强北 和 深圳会展中心 的重叠，半径3公里');
  assert.ok(intent && intent.target === '华强北' && intent.peers[0] === '深圳会展中心');
  assert.equal(intent.radius, 3000);

  const msgs = [{ role: 'system', content: 'sys' }];
  for (let i = 0; i < 10; i += 1) {
    msgs.push({ role: 'user', content: `q${i}` });
    msgs.push({ role: 'assistant', content: '', tool_calls: [{ id: `t${i}`, type: 'function', function: { name: 'f', arguments: '{}' } }] });
    msgs.push({ role: 'tool', tool_call_id: `t${i}`, content: '{}' });
  }
  const pruned = pruneMessages(msgs);
  assert.equal(pruned[0].role, 'system');
  assert.equal(pruned[1].role, 'user');
});

test('Agent 工具循环（注入模拟模型）按协议回填 tool 结果并落库', async () => {
  const tp = { population: 1000, ageBuckets: { '19-24岁': 1 }, consumption: { 等级4: 1 } };
  const pp = { population: 2000, ageBuckets: { '19-24岁': 1 }, consumption: { 等级4: 1 } };
  const m = computePairMetrics({
    target: { query: 'A', lng: 0, lat: 0, radius: 1500 },
    peer: { query: 'B', lng: 0.01, lat: 0, radius: 1500 },
    targetProfile: tp,
    peerProfile: pp,
    unionProfile: { population: 2400 }
  });
  const fakeResult = {
    mode: 'competition-overlap', profileDate: '20261217', radius: 1500,
    target: { query: 'A', address: 'A', population: 1000, ...tp },
    relations: [m], failedPeers: [], metricNote: 'test', narrative: 'A×B 重叠 25%'
  };

  let calls = 0;
  let savedCount = 0;
  const mockLlm = {
    isConfigured: () => true,
    chat: async ({ messages }) => {
      calls += 1;
      if (calls === 1) {
        return {
          finishReason: 'tool_calls',
          message: { content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'analyze_overlap', arguments: '{"targetQuery":"A","peerQueries":["B"]}' } }] }
        };
      }
      assert.ok(messages.some((x) => x.role === 'tool' && x.tool_call_id === 'call_1'));
      return { finishReason: 'stop', message: { content: '\\\\n/nA 与 B 重叠系数为 25%，A 交叉到访率 60%，反向 30%。' } };
    }
  };

  const out = await runAgentTurn(
    { message: '分析 A 和 B' },
    {
      llm: mockLlm,
      runCompetition: async () => fakeResult,
      store: { save: () => { savedCount += 1; return { id: '20261225-000000-abcd', createdAt: '2026-12-25T00:00:00Z' }; } }
    }
  );
  assert.equal(calls, 2);
  assert.equal(savedCount, 1);
  assert.equal(out.meta.replyAudit, 'passed');
  assert.ok(out.reply.startsWith('A 与 B'));
  assert.ok(compactAnalysisForLlm(fakeResult).pairs[0].jaccardPct === 25);
});

test('历史列表只返回当前客源重叠结构记录且按参数去重', () => {
  const store = require('../server/store');
  const items = store.list();
  const keys = new Set();
  for (const item of items) {
    const record = store.get(item.id);
    assert.ok(record && record.data && record.data.mode === 'competition-overlap');
    const key = `${record.data.target.query}|${record.data.radius}|${record.data.relations.map((r) => r.peerQuery).sort().join(',')}`;
    assert.equal(keys.has(key), false, `重复历史 ${key}`);
    keys.add(key);
  }
});

test('MCP 工具 schema 保留官方名称，公交压缩按耗时选最快而非第 0 条', () => {
  const { buildMcpToolDefinitions, compactMcpResult } = require('../server/mcp-bridge');
  const defs = buildMcpToolDefinitions([]);
  assert.equal(defs.length, 4);
  assert.ok(defs.every((d) => d.type === 'function' && d.function.name.startsWith('maps_')));

  const compact = compactMcpResult('maps_direction_transit_integrated', {
    transits: [
      { duration: '6111', distance: '30000', walking_distance: '4259' },
      { duration: '1740', distance: '28000', walking_distance: '900' }
    ]
  });
  assert.equal(compact.fastest.durationMin, 29);
  assert.equal(compact.alternatives[0].durationMin, 102);
});

test('公交可达性分层覆盖近/中/远/未知及接驳说明', () => {
  const { reachabilityFromCommute } = require('../server/overlap');
  assert.equal(reachabilityFromCommute({ transitMinutes: 15, driveMinutes: 10 }).reachCode, 'near');
  const mid = reachabilityFromCommute({ transitMinutes: 29, driveMinutes: 12 });
  assert.equal(mid.reachCode, 'mid');
  assert.ok(mid.reachMeaning.includes('12'));
  assert.equal(reachabilityFromCommute({ transitMinutes: 62, driveMinutes: 36 }).reachCode, 'far');
  assert.equal(reachabilityFromCommute(null).reachCode, 'unknown');
});

test('Agent 自主调用高德 MCP 工具并产生 amap-mcp trace（使用真实桥接层与模拟MCP传输）', async () => {
  const realBridge = require('../server/mcp-bridge');
  const testBridge = { ...realBridge, getAgentMcpToolDefinitions: async () => realBridge.buildMcpToolDefinitions([]) };
  const mcpCalls = [];
  const mockMcpClient = {
    isConfigured: () => true,
    callTool: async (name, args) => {
      mcpCalls.push({ name, args });
      return { transits: [{ duration: '3553', distance: '30143', walking_distance: '877' }] };
    }
  };

  let llmCalls = 0;
  let lastTrace = [];
  let toolsSeen = [];
  const mockLlm = {
    isConfigured: () => true,
    chat: async ({ messages, tools }) => {
      toolsSeen = tools.map((t) => t.function.name);
      llmCalls += 1;
      if (llmCalls === 1) {
        return {
          finishReason: 'tool_calls',
          message: {
            content: '',
            tool_calls: [{ id: 'mcp_call_1', type: 'function', function: { name: 'maps_direction_transit_integrated', arguments: '{"origin":"114.31,22.61","destination":"114.41,22.71","city":"深圳","cityd":"深圳"}' } }]
          }
        };
      }
      assert.ok(messages.some((x) => x.role === 'tool' && x.tool_call_id === 'mcp_call_1' && x.content.includes('"durationMin":59')));
      return { finishReason: 'stop', message: { content: '高德 MCP 公交最快约 59 分钟，属于跨区出行。' } };
    }
  };

  const out = await runAgentTurn(
    { message: '请直接调用 MCP 查两地公交要多久', onEvent: (e) => { lastTrace = e.trace; } },
    {
      llm: mockLlm,
      mcpBridge: testBridge,
      mcpClient: mockMcpClient
    }
  );

  assert.ok(toolsSeen.includes('maps_direction_transit_integrated'), 'LLM 工具列表应包含高德 MCP 工具');
  assert.equal(mcpCalls.length, 1);
  assert.equal(mcpCalls[0].name, 'maps_direction_transit_integrated');
  assert.ok(lastTrace.some((t) => t.provider === 'amap-mcp' && t.tool === 'maps_direction_transit_integrated'));
  assert.equal(out.meta.aiMode, 'longcat-tool-agent');
  assert.equal(out.meta.replyAudit, 'passed');
});
