'use strict';

/* global AMap */

const TARGET_COLOR = '#2F5D8A';
const PEER_COLORS = ['#C08A2E', '#7A5C8E'];
const AGE_KEYS = ['19-24岁', '25-29岁', '30-34岁', '35-39岁', '40-44岁', '45-49岁', '50-54岁', '55-59岁', '60-64岁', '65岁以上'];
const CONS_KEYS = ['等级1', '等级2', '等级3', '等级4'];

const state = {
  config: {},
  health: null,
  presets: [],
  analysis: null,
  selectedPeer: 0,
  agentSessionId: null,
  agentTrace: [],
  aiReplyMap: {},
  sourceBadge: '',
  plans: [],
  amap: null,
  amapMap: null,
  runningToken: 0
};

const $ = (sel) => document.querySelector(sel);

const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);

const fmt = (n) => Number(n || 0).toLocaleString('zh-CN');
const pct1 = (n) => `${((Number(n) || 0) * 100).toFixed(1)}%`;
const toPctText = (v) => `${(Number(v) || 0).toFixed(1)}%`;

async function api(path, options) {
  const res = await fetch(path, options);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { error: text.slice(0, 160) };
  }
  if (!res.ok) throw new Error((body && body.error) || `${res.status} 请求失败`);
  return body;
}

function postJson(path, payload) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollJob(jobId, onProgress) {
  let failures = 0;
  for (let i = 0; i < 420; i += 1) {
    try {
      const snap = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      failures = 0;
      if (onProgress) onProgress(snap);
      if (snap.status === 'done') return snap;
      if (snap.status === 'error') throw new Error(snap.error || '任务执行失败');
    } catch (err) {
      if (err.message && (err.message.includes('失败') || err.message.includes('额度') || err.message.includes('无法解析'))) throw err;
      failures += 1;
      if (failures >= 4) throw err;
    }
    await sleep(1200);
  }
  throw new Error('任务等待超时，请稍后在历史记录中查看是否已完成');
}

/* ---------------- 初始化 ---------------- */

async function init() {
  bindEvents();
  const [config, health, presetData] = await Promise.all([
    api('/api/config').catch(() => ({})),
    api('/api/health').catch(() => null),
    api('/api/competition/presets').catch(() => ({ presets: [] }))
  ]);
  state.config = config || {};
  state.health = health;
  state.presets = (presetData && presetData.presets) || [];
  renderHealth();
  renderPresetButtons();
  await loadHistory();

  const params = new URLSearchParams(location.search);
  try {
    if (params.get('plan')) {
      await loadRecord(params.get('plan'));
    } else if (params.get('preset')) {
      await loadPreset(params.get('preset'), true);
    } else {
      // 首页默认秒开一个真实预置快照，评委打开即有完整看板
      await loadPreset('hqb-dual', true);
    }
  } catch (err) {
    $('#empty').hidden = false;
    console.error(err);
  }
}

function bindEvents() {
  $('#ask-agent').addEventListener('click', () => askAgent());
  $('#agent-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      askAgent();
    }
  });
  document.querySelectorAll('#agent-prompts button').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('#agent-input').value = btn.dataset.prompt || btn.textContent;
      askAgent();
    });
  });
  $('#run-competition').addEventListener('click', runFormCompetition);
  $('#ask-from-form').addEventListener('click', () => {
    const target = $('#target-address').value.trim();
    const peers = $('#peer-address').value.trim();
    const prompt = `请对目标「${target}」和对标「${peers}」做真实客群重叠分析，给出主要对标判断与招商建议（采样半径 ${$('#radius').value} 米）`;
    $('#agent-input').value = prompt;
    openAiDrawer();
    askAgent(prompt);
  });
  $('#share').addEventListener('click', shareAnalysis);
  $('#export').addEventListener('click', exportCsv);
  $('#history-btn').addEventListener('click', openDrawer);
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#drawer-mask').addEventListener('click', closeDrawer);
  $('#ai-open').addEventListener('click', openAiDrawer);
  $('#ai-close').addEventListener('click', closeAiDrawer);
  $('#ai-mask').addEventListener('click', closeAiDrawer);
  $('#hero-ai').addEventListener('click', openAiDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDrawer();
      closeAiDrawer();
      const mask = $('#share-modal-mask');
      if (mask) mask.hidden = true;
    }
  });
}

function renderHealth() {
  const ds = (state.health && state.health.dataSources) || {};
  const items = [
    ds.amapWeb && ds.amapWeb.configured ? '高德 API ✓' : '高德 API ✗',
    ds.qianyu && ds.qianyu.configured ? '千舆 ✓' : '千舆 ✗',
    ds.amapMcp && ds.amapMcp.configured ? 'MCP ✓' : 'MCP ✗',
    ds.llm && ds.llm.configured ? `${ds.llm.model || 'LongCat'} ✓` : 'LongCat 未配置'
  ];
  $('#ds-badge').textContent = items.join(' · ');
  const aiStatus = $('#ai-status');
  if (ds.llm && !ds.llm.configured && aiStatus) {
    aiStatus.textContent = '未配置模型 Key：将自动使用本地规则解析地址并真实测算';
  }
}

function renderPresetButtons() {
  $('#presets').innerHTML =
    '<span class="prompt-label">预置案例 / PRESETS：</span>' +
    state.presets
      .map((p) => `<button data-preset-id="${esc(p.id)}" title="${esc(p.description)}">${esc(p.shortLabel || p.label)}</button>`)
      .join('');
  document.querySelectorAll('#presets button').forEach((btn) => {
    btn.addEventListener('click', () => loadPreset(btn.dataset.presetId).catch((err) => toast(err.message)));
  });
}

/* ---------------- 数据加载与任务 ---------------- */

function pickDefaultPeer(d) {
  let best = 0;
  (d.relations || []).forEach((r, i) => {
    if ((r.jaccard || 0) > (d.relations[best].jaccard || 0)) best = i;
  });
  return best;
}

async function loadPreset(id, silent = false) {
  const d = await api(`/api/competition/presets/${encodeURIComponent(id)}`);
  state.analysis = d;
  state.selectedPeer = pickDefaultPeer(d);
  state.agentTrace = [];
  state.sourceBadge = '预置案例快照 · 本地秒开';
  fillFormFromAnalysis(d);
  render(d);
  if (!silent) toast('已加载预置案例快照（未消耗新千舆积分）');
}

function fillFormFromAnalysis(d) {
  if (d.target && d.target.query) $('#target-address').value = d.target.query;
  if (d.relations && d.relations.length) $('#peer-address').value = d.relations.map((r) => r.peerQuery).join(', ');
  if (d.radius) $('#radius').value = String(d.radius);
}

async function loadRecord(id) {
  const rec = await api(`/api/plans/${encodeURIComponent(id)}`);
  if (!rec || !rec.data) throw new Error('记录不存在或格式过旧');
  const d = { ...rec.data, id: rec.data.id || rec.id, createdAt: rec.data.createdAt || rec.createdAt };
  state.analysis = d;
  state.selectedPeer = pickDefaultPeer(d);
  state.agentTrace = [];
  state.sourceBadge = '历史记录 · 只读回看';
  fillFormFromAnalysis(d);
  render(d);
  closeDrawer();
}

function traceRowsHtml(list) {
  return (list || [])
    .map(
      (t, i) => `<div class="trace-row" title="${esc(JSON.stringify(t.params || {}))}">
        <span class="trace-step">${esc(t.step || i + 1)}</span>
        <span class="trace-name">${esc(t.name)}${t.provider ? `<div class="trace-provider">${esc(t.provider)}</div>` : ''}</span>
        <span class="trace-tool">${esc(t.tool || '')}</span>
        <span class="trace-status ${esc(t.status || 'ok')}">${esc(t.status || 'ok')}</span>
        <span class="trace-summary">${esc(t.summary || '')}</span>
      </div>`
    )
    .join('');
}

async function runFormCompetition() {
  const target = $('#target-address').value.trim();
  const peers = $('#peer-address').value
    .split(/[,，;；\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2);
  if (!target || !peers.length) {
    toast('请填写目标商圈与至少 1 个对标商圈');
    return;
  }

  const token = ++state.runningToken;
  const runBtn = $('#run-competition');
  runBtn.disabled = true;
  $('#job-progress').hidden = false;
  $('#job-progress-title').textContent = `正在实时测算：${target} vs ${peers.join('、')}`;
  $('#job-progress-sub').textContent = '启动中…';

  try {
    const created = await postJson('/api/competition/jobs', {
      target,
      peers,
      radius: Number($('#radius').value) || 1500
    });
    const startedAt = Date.now();
    const snap = await pollJob(created.jobId, (s) => {
      if (token !== state.runningToken) return;
      const sec = Math.round((Date.now() - startedAt) / 1000);
      $('#job-progress-sub').textContent = `已用时 ${sec}s · 当前：${s.currentStep || '计算中'}（首次新区域需千舆计算约 1–2 分钟）`;
      $('#job-live-trace').innerHTML = traceRowsHtml(s.trace) || '<div class="trace-summary">正在连接数据源…</div>';
    });
    if (token !== state.runningToken) return;
    $('#job-progress').hidden = true;
    state.analysis = snap.analysis;
    state.selectedPeer = pickDefaultPeer(snap.analysis);
    state.agentTrace = [];
    state.sourceBadge = '实时任务完成（可展开底部链路核验）';
    render(state.analysis);
    await loadHistory();
    window.scrollTo({ top: $('#result').offsetTop - 80, behavior: 'smooth' });
  } catch (err) {
    if (token !== state.runningToken) return;
    $('#job-progress').hidden = false;
    $('#job-progress-sub').textContent = `测算未完成：${err.message}`;
  } finally {
    if (token === state.runningToken) runBtn.disabled = false;
  }
}

async function askAgent(messageArg) {
  openAiDrawer();
  const input = $('#agent-input');
  const message = String(messageArg || input.value || '').trim();
  if (!message) {
    input.focus();
    return;
  }

  const token = ++state.runningToken;
  const btn = $('#ask-agent');
  btn.disabled = true;
  input.value = '';
  appendChatMessage('user', message);
  $('#agent-progress').hidden = false;
  $('#agent-progress-title').textContent = 'LongCat 正在理解问题…';
  $('#agent-live-trace').innerHTML = '';

  try {
    const created = await postJson('/api/agent/jobs', {
      sessionId: state.agentSessionId,
      message
    });
    const startedAt = Date.now();
    const snap = await pollJob(created.jobId, (s) => {
      if (token !== state.runningToken) return;
      const sec = Math.round((Date.now() - startedAt) / 1000);
      $('#agent-progress-title').textContent = `${s.currentStep || 'AI 推理中'} · 已用时 ${sec}s`;
      $('#agent-live-trace').innerHTML = traceRowsHtml(s.trace);
    });

    if (token !== state.runningToken) return;
    $('#agent-progress').hidden = true;
    state.agentSessionId = snap.sessionId || state.agentSessionId;
    state.agentTrace = snap.trace || [];

    if (snap.analysis) {
      state.analysis = snap.analysis;
      state.selectedPeer = pickDefaultPeer(snap.analysis);
      state.sourceBadge = 'AI 实时工具调用结果';
      if (snap.reply) state.analysis.aiReply = state.analysis.aiReply || snap.reply;
      if (snap.meta) state.analysis.aiMeta = state.analysis.aiMeta || snap.meta;
      fillFormFromAnalysis(state.analysis);
      render(state.analysis);
      loadHistory();
    }

    const metaText = describeAiMeta(snap.meta);
    appendChatMessage('assistant', snap.reply || '已完成处理，请查看看板。', metaText, Boolean(snap.analysis));
  } catch (err) {
    if (token !== state.runningToken) return;
    $('#agent-progress').hidden = true;
    appendChatMessage('assistant', `本次处理未完成：${err.message}\n你可以稍后再试，或先用下方“参数测算”直接跑该商圈。`, '提示', false);
  } finally {
    if (token === state.runningToken) btn.disabled = false;
  }
}

function describeAiMeta(meta) {
  if (!meta) return 'LongCat-2.5';
  const parts = [];
  if (meta.aiMode === 'longcat-tool-agent') parts.push('LongCat-2.5 工具调用');
  else if (meta.aiMode === 'fallback-rule') parts.push('模型降级·本地规则真实测算');
  else parts.push(meta.aiMode || 'AI');
  const auditMap = {
    passed: '数字核验通过',
    'passed-after-retry': '数字复核后通过',
    'fallback-deterministic': '已用确定性摘要保护数字',
    deterministic: '确定性计算结果'
  };
  if (auditMap[meta.replyAudit]) parts.push(auditMap[meta.replyAudit]);
  return parts.join(' · ');
}

function formatRichText(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

function appendChatMessage(role, text, metaText, withJump) {
  const wrap = document.createElement('div');
  wrap.className = `chat-msg ${role}`;
  wrap.innerHTML = `<div class="chat-role">${role === 'user' ? '你' : 'LongCat 分析师'}</div>
    <div class="chat-body">${formatRichText(text)}</div>
    ${metaText ? `<div class="chat-meta">${esc(metaText)}</div>` : ''}`;
  if (withJump) {
    const jump = document.createElement('button');
    jump.className = 'ghost chat-jump';
    jump.textContent = '定位到下方同步看板 ↓';
    jump.onclick = () => window.scrollTo({ top: $('#result').offsetTop - 80, behavior: 'smooth' });
    wrap.querySelector('.chat-meta').appendChild(jump);
  }
  $('#chat-list').appendChild(wrap);
  $('#chat-list').scrollTop = $('#chat-list').scrollHeight;
}

/* ---------------- 看板渲染 ---------------- */

function selectedNarrative(d, p) {
  const parts = [];
  parts.push(
    `目标「${d.target.query}」与对标「${p.peerQuery}」中心相距 ${p.centerDistanceKm} km，` +
      `合并去重后并集 ${fmt(p.unionPopulation)} 台设备，其中共同到访 ${fmt(p.overlapDevices)} 台（重叠系数 ${pct1(p.jaccard)}）。`
  );
  parts.push(
    `目标设备中 ${pct1(p.rateOfTarget)} 同期也到过对标圈，对标设备中 ${pct1(p.rateOfPeer)} 同期也到过目标圈（交叉到访率差 ${p.asymmetryPp >= 0 ? '+' : ''}${p.asymmetryPp} 个百分点）。`
  );
  const c = p.commute || {};
  const tMin = c.transitMinutes != null ? `${Math.round(c.transitMinutes)} 分钟` : '—';
  const dMin = c.driveMinutes != null ? `${Math.round(c.driveMinutes)} 分钟` : '—';
  parts.push(`高德 MCP 通勤校验：中心间公交地铁约 ${tMin}、驾车约 ${dMin}，可达性为「${p.reachTag || '未分层'}」（${p.reachMeaning || ''}）。`);
  parts.push(
    `年龄相似度 ${pct1(p.ageSimilarity)}、消费相似度 ${pct1(p.consumptionSimilarity)}，综合 ${pct1(p.similarity)}，关系归为「${p.name}」。${p.strategyHint}`
  );
  if (p.circleOverlapShare > 0) parts.push(`注意：两个圆形采样区本身有 ${pct1(p.circleOverlapShare)} 几何重叠。`);
  return parts.join('');
}

function render(d) {
  if (!d || !d.relations || !d.relations.length) {
    $('#empty').hidden = false;
    $('#result').hidden = true;
    return;
  }
  if (state.selectedPeer >= d.relations.length) state.selectedPeer = 0;
  const p = d.relations[state.selectedPeer];

  $('#empty').hidden = true;
  $('#result').hidden = false;

  renderHero(d, p);
  renderStats(d, p);
  renderMatrix(d);
  renderAiSummary(d);
  renderBreakdown(d, p);
  renderAgeCompare(d, p);
  renderConsCompare(d, p);
  renderWarnings(d);
  renderTrace(d);
  renderMap(d);
}

function renderHero(d, p) {
  const c = p.commute || {};
  const t = c.transitMinutes != null ? Math.round(c.transitMinutes) : null;
  const dm = c.driveMinutes != null ? Math.round(c.driveMinutes) : null;
  $('#headline').innerHTML = `<span class="headline-line">${esc(d.target.query)} × ${esc(p.peerQuery)}</span><span class="headline-line headline-sub">${pct1(p.jaccard)} · ${esc(p.name)}</span>`;
  const items = [
    `两圈合并去重后共同到访 <b>${fmt(p.overlapDevices)}</b> 台设备，重叠系数 <b>${pct1(p.jaccard)}</b>。`,
    `本目标设备中 <b>${pct1(p.rateOfTarget)}</b> 同期也到过对标圈；反向交叉率 <b>${pct1(p.rateOfPeer)}</b>，独有客群占比 <b>${pct1(p.targetOnlyShare)}</b>。`,
    `MCP 通勤：公交约 <b>${t != null ? t : '—'}</b> 分钟 / 驾车约 <b>${dm != null ? dm : '—'}</b> 分钟，可达性为「${esc(p.reachTag || '未分层')}」；画像相似度 <b>${pct1(p.similarity)}</b>。`,
    `<b>${esc(p.name)}</b>。${esc(p.strategyHint || '')}`
  ];
  $('#narrative').innerHTML = `<ol class="narrative-list">${items.map((x) => `<li>${x}</li>`).join('')}</ol>`;
  const badges = [
    state.sourceBadge || '分析结果',
    `统计日期 ${d.profileDate}`,
    `采样半径 ${(d.radius / 1000).toFixed(1)} km`,
    `并集 ${fmt(p.unionPopulation)} 台`
  ].filter(Boolean);
  $('#summary-meta').innerHTML = badges.map((b) => `<span>${esc(b)}</span>`).join('');
}

function renderStats(d, p) {
  const c = p.commute || {};
  $('#stats').innerHTML = [
    `<div class="stat"><span>共同到访设备 / SHARED</span><b>${fmt(p.overlapDevices)}</b><small>目标 ${fmt(d.target.population)} + 对标 ${fmt(p.peerPopulation)} − 并集 ${fmt(p.unionPopulation)}</small></div>`,
    `<div class="stat is-key"><span>重叠系数 / JACCARD</span><b>${pct1(p.jaccard)}</b><small>本目标交叉 ${pct1(p.rateOfTarget)} · 反向 ${pct1(p.rateOfPeer)}</small></div>`,
    `<div class="stat"><span>本目标独有客群 / EXCLUSIVE</span><b>${pct1(p.targetOnlyShare)}</b><small>${fmt(p.targetOnlyDevices)} 台同期未出现在对标圈</small></div>`,
    `<div class="stat"><span>MCP 通勤 / COMMUTE</span><b>${c.transitMinutes != null ? Math.round(c.transitMinutes) : '—'}<em>分</em></b><small>驾车 ${c.driveMinutes != null ? Math.round(c.driveMinutes) : '—'} 分 · ${esc(p.reachTag || '未分层')}</small></div>`
  ].join('');
}

function renderMatrix(d) {
  const peers = (d.relations || []).map((r, idx) => ({ r, idx })).sort((a, b) => b.r.jaccard - a.r.jaccard);
  const rows = [
    ['重叠系数 J', (r) => pct1(r.jaccard)],
    ['目标交叉率', (r) => pct1(r.rateOfTarget)],
    ['对标交叉率', (r) => pct1(r.rateOfPeer)],
    ['共同到访设备', (r) => fmt(r.overlapDevices)],
    ['本目标独有占比', (r) => pct1(r.targetOnlyShare)],
    ['画像相似度', (r) => pct1(r.similarity)],
    ['中心距离', (r) => `${r.centerDistanceKm} km`],
    ['公交 / 驾车', (r) => `${r.commute && r.commute.transitMinutes != null ? Math.round(r.commute.transitMinutes) + ' 分' : '—'} / ${r.commute && r.commute.driveMinutes != null ? Math.round(r.commute.driveMinutes) + ' 分' : '—'}`],
    ['可达分层', (r) => r.reachTag || '未分层', true]
  ];
  const head = peers.map(({ r, idx }) => {
    const active = idx === state.selectedPeer ? ' is-active' : '';
    const badgeCls = r.overlapLevel === 'high' ? 'high' : r.overlapLevel === 'low' ? 'low' : 'mid';
    return `<th class="peer-col${active}"><button class="col-select" data-rel-idx="${idx}"><span class="peer-head"><span class="peer-name">${esc(r.peerQuery)}</span><span class="peer-meta"><span class="rel-badge ${badgeCls}">${esc(r.name)}</span></span><span class="reach-sub">${esc(r.reachTag || '')}</span></span></button></th>`;
  }).join('');
  const body = rows.map(([label, fn, text]) => {
    const cells = peers.map(({ r, idx }) => {
      const active = idx === state.selectedPeer ? ' is-active' : '';
      return `<td class="peer-col${active}${text ? ' text-cell' : ' num'}">${fn(r)}</td>`;
    }).join('');
    return `<tr><td class="metric-col"><span class="metric-label">${label}</span></td>${cells}</tr>`;
  }).join('');
  const th = d.thresholds || { highJaccard: 0.4, midJaccard: 0.2, highSimilarity: 0.95 };
  $('#relation-table').innerHTML = `
    <div class="table-scroll"><table class="matrix">
      <thead><tr><th class="metric-col"><span class="metric-label">指标 / METRIC</span></th>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table></div>
    <div class="threshold-bar">
      <span>阈值 / THRESHOLDS</span>
      <label>高重叠 J ≥ <input type="number" id="th-high-j" step="0.05" min="0.05" max="0.95" value="${th.highJaccard}"></label>
      <label>低重叠 J &lt; <input type="number" id="th-mid-j" step="0.05" min="0.05" max="0.95" value="${th.midJaccard}"></label>
      <label>高相似度 ≥ <input type="number" id="th-high-s" step="0.01" min="0.05" max="0.99" value="${th.highSimilarity}"></label>
      <button class="ghost th-btn" id="apply-thresholds">应用重判</button>
      <span class="th-note">本地秒级 · 0 千舆积分</span>
    </div>`;
  $('#relation-table').querySelectorAll('[data-rel-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedPeer = Number(el.dataset.relIdx) || 0;
      render(state.analysis);
    });
  });
  $('#apply-thresholds').addEventListener('click', applyThresholds);
}

function renderAiSummary(d) {
  const aiText = (d.aiReply && d.id && d.aiReply) || state.aiReplyMap[d.id];
  const box = $('#ai-callout');
  if (!aiText) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = `<div class="ai-summary-head"><h2>AI 解读 / AI READING</h2><span>${esc(describeAiMeta(d.aiMeta || {}))}</span></div><div class="ai-summary-body">${formatRichText(aiText)}</div>`;
}


async function applyThresholds() {
  const d = state.analysis;
  if (!d || !d.id) {
    toast('请先完成一次已保存的测算');
    return;
  }
  const thresholds = {
    highJaccard: Number($('#th-high-j').value),
    midJaccard: Number($('#th-mid-j').value),
    highSimilarity: Number($('#th-high-s').value)
  };
  try {
    const updated = await postJson('/api/competition/reclassify', { analysisId: d.id, thresholds });
    state.analysis = updated;
    state.selectedPeer = pickDefaultPeer(updated);
    state.sourceBadge = `阈值重判（高重叠 ≥ ${updated.thresholds.highJaccard}）`;
    render(updated);
    await loadHistory();
    toast('已按新阈值重判关系类型（未重新消耗千舆积分）');
  } catch (err) {
    toast(err.message);
  }
}

function renderBreakdown(d, p) {
  $('#breakdown-sub').textContent = `当前对标：${p.peerQuery}`;
  const segment = (share, color) =>
    `<div class="seg-item" style="width:${Math.max(0, share * 100).toFixed(2)}%;background:${color}"></div>`;
  const c = p.commute || {};
  const reach = c.transitMinutes != null || c.driveMinutes != null
    ? `<div class="reach-strip">
        <div class="reach-cell"><span>公交 / TRANSIT</span><b>${c.transitMinutes != null ? Math.round(c.transitMinutes) : '—'}<em>分</em></b></div>
        <div class="reach-cell"><span>驾车 / DRIVE</span><b>${c.driveMinutes != null ? Math.round(c.driveMinutes) : '—'}<em>分</em></b></div>
        <div class="reach-tag">${esc(p.reachTag || '未分层')}</div>
      </div>
      <div class="reach-meaning">${esc(p.reachMeaning || '')}</div>`
    : '';
  $('#pair-breakdown').innerHTML = `${reach}
    <div class="bar-group">
      <div class="bar-caption"><span>站在「${esc(d.target.query)}」看</span><b>交叉 ${pct1(p.rateOfTarget)}</b></div>
      <div class="stack-bar">${segment(p.targetOnlyShare, '#C9D8E6')}${segment(p.rateOfTarget, TARGET_COLOR)}</div>
      <div class="bar-legend-text">浅蓝 本目标独有 ${fmt(p.targetOnlyDevices)} 台 · 深蓝 共同到访 ${fmt(p.overlapDevices)} 台</div>
    </div>
    <div class="bar-group">
      <div class="bar-caption"><span>站在「${esc(p.peerQuery)}」看</span><b>交叉 ${pct1(p.rateOfPeer)}</b></div>
      <div class="stack-bar">${segment(p.peerOnlyShare, '#E8D3A8')}${segment(p.rateOfPeer, '#C08A2E')}</div>
      <div class="bar-legend-text">浅橙 对标独有 ${fmt(p.peerOnlyDevices)} 台 · 深橙 共同到访 ${fmt(p.overlapDevices)} 台</div>
    </div>
    <div class="insight-note"><b>怎么读：</b>两边体量不同，交叉率常不相等；横向排名看 Jaccard，基本盘独立性看独有占比。</div>`;
}

function groupedBars(keys, aObj, bObj) {
  const max = Math.max(0.05, ...keys.map((k) => Math.max(aObj[k] || 0, bObj[k] || 0)));
  return keys
    .map((k) => {
      const a = aObj[k] || 0;
      const b = bObj[k] || 0;
      return `<div class="gb-row">
        <span class="gb-label">${esc(k)}</span>
        <div class="gb-bars">
          <div class="gb-line"><i style="width:${((a / max) * 100).toFixed(1)}%;background:${TARGET_COLOR}"></i><em>${pct1(a)}</em></div>
          <div class="gb-line"><i style="width:${((b / max) * 100).toFixed(1)}%;background:#C08A2E"></i><em>${pct1(b)}</em></div>
        </div>
      </div>`;
    })
    .join('');
}

function renderAgeCompare(d, p) {
  const keys = AGE_KEYS.filter((k) => (d.target.ageBuckets && k in d.target.ageBuckets) || (p.peerProfile.ageBuckets && k in p.peerProfile.ageBuckets));
  $('#age-sub').textContent = `蓝：${d.target.query} · 橙：${p.peerQuery}`;
  $('#age-compare').innerHTML = groupedBars(keys, d.target.ageBuckets || {}, p.peerProfile.ageBuckets || {}) +
    `<div class="bar-legend"><span><i style="background:${TARGET_COLOR}"></i>${esc(d.target.query)}</span><span><i style="background:#C08A2E"></i>${esc(p.peerQuery)}</span></div>`;
}

function renderConsCompare(d, p) {
  const bars = groupedBars(CONS_KEYS, d.target.consumption || {}, p.peerProfile.consumption || {});
  const chips = (arr) =>
    (arr || []).slice(0, 4).map((x) => `<span class="res-chip">${esc(x.name)} ${pct1(x.share)}</span>`).join('') || '<span class="muted">—</span>';
  $('#cons-compare').innerHTML = `<div class="cons-block">
      <div class="cons-title">消费等级 / CONSUMPTION</div>
      ${bars}
      <div class="bar-legend"><span><i style="background:${TARGET_COLOR}"></i>${esc(d.target.query)}</span><span><i style="background:#C08A2E"></i>${esc(p.peerQuery)}</span></div>
    </div>
    <div class="res-block"><b>${esc(d.target.query)} 常驻来源 Top</b><div>${chips(d.target.topResident)}</div></div>
    <div class="res-block"><b>${esc(p.peerQuery)} 常驻来源 Top</b><div>${chips(p.peerProfile.topResident)}</div></div>`;
}

function renderWarnings(d) {
  const list = [];
  for (const f of d.failedPeers || []) list.push(`${f.query || '对标区域'}：${f.error}`);
  for (const r of d.relations || []) for (const w of r.warnings || []) list.push(`${r.peerQuery}：${w}`);
  const box = $('#warnings-box');
  if (!list.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = `<b>口径与完整性提示：</b><ul>${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

function renderTrace(d) {
  const agentLen = (state.agentTrace || []).length;
  const calcLen = (d.trace || []).length;
  $('#trace-count').textContent = agentLen ? `AI ${agentLen} 步 · 数据 ${calcLen} 步` : `数据 ${calcLen} 步`;
  const agentPart = agentLen
    ? `<div class="trace-group-title">AI 编排 / LONG CAT</div>${traceRowsHtml(state.agentTrace)}`
    : '';
  const calcPart = `<div class="trace-group-title">数据与计算 / DATA &amp; CALC</div>${traceRowsHtml(d.trace || [])}`;
  $('#trace').innerHTML = agentPart + calcPart;
}

/* ---------------- 地图（直接画真实采样圆） ---------------- */

function renderMap(d) {
  $('#legend').innerHTML = `
    <span class="item"><span class="swatch" style="background:${TARGET_COLOR}"></span>目标采样圆（${esc(d.target.query)}）</span>
    ${d.relations.map((r, i) => `<span class="item"><span class="swatch" style="background:${PEER_COLORS[i % PEER_COLORS.length]}"></span>${esc(r.peerQuery)}</span>`).join('')}
    <span class="item">虚线标注 = 重叠系数 J</span>`;
  $('#navi-link').href = d.naviUrl || '#';
  if (state.config.amapJsKey) {
    ensureAMap()
      .then((NS) => {
        if (!NS) throw new Error('AMap load failed');
        state.amap = NS;
        clearTimeout(state.amapMapTimer);
        state.amapMapTimer = setTimeout(() => {
          const latest = state.analysis || d;
          try {
            renderAMap(latest);
          } catch (e) {
            console.warn('AMap 渲染降级为 SVG：', e && e.message);
            renderSvgMap(latest);
          }
        }, 60);
        $('#map-note').textContent = '高德地图 · 真实采样半径';
      })
      .catch(() => {
        $('#map-note').textContent = 'SVG 示意图';
        renderSvgMap(d);
      });
  } else {
    $('#map-note').textContent = 'SVG 示意图（未配置 JS Key）';
    renderSvgMap(d);
  }
}

function ensureAMap() {
  if (state.amap || window.AMap) {
    state.amap = state.amap || window.AMap;
    return Promise.resolve(state.amap);
  }
  if (!state.config.amapJsKey) return Promise.resolve(null);
  return new Promise((resolve) => {
    if (state.config.amapJsSecurityCode) window._AMapSecurityConfig = { securityJsCode: state.config.amapJsSecurityCode };
    const script = document.createElement('script');
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(state.config.amapJsKey)}`;
    script.onload = () => resolve(window.AMap || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
}

function renderAMap(d) {
  const NS = state.amap;
  let map = state.amapMap;
  if (map && document.getElementById('amap-container')) {
    try {
      map.clearMap();
    } catch {
      /* ignore */
    }
  } else {
    const container = $('#map');
    container.innerHTML = '<div id="amap-container" class="amap"></div>';
    map = new NS.Map('amap-container', { zoom: 12, center: [d.target.lng, d.target.lat], viewMode: '2D' });
    state.amapMap = map;
  }

  const fitItems = [];
  const targetCircle = new NS.Circle({
    center: [d.target.lng, d.target.lat],
    radius: d.target.radius || d.radius,
    strokeColor: TARGET_COLOR,
    strokeWeight: 2.5,
    fillColor: TARGET_COLOR,
    fillOpacity: 0.1
  });
  targetCircle.setMap(map);
  fitItems.push(targetCircle);

  const centerMarker = new NS.Marker({
    position: [d.target.lng, d.target.lat],
    label: { content: `目标·${d.target.query.replace(/^深圳/, '')}`, offset: new NS.Pixel(-150, 10) }
  });
  centerMarker.setMap(map);

  d.relations.forEach((r, i) => {
    const color = PEER_COLORS[i % PEER_COLORS.length];
    const active = i === state.selectedPeer;
    const circle = new NS.Circle({
      center: [r.peerLocation.lng, r.peerLocation.lat],
      radius: r.peerLocation.radius || d.radius,
      strokeColor: color,
      strokeWeight: active ? 3 : 1.8,
      strokeOpacity: active ? 0.95 : 0.6,
      fillColor: color,
      fillOpacity: active ? 0.18 : 0.08
    });
    circle.setMap(map);
    fitItems.push(circle);

    const line = new NS.Polyline({
      path: [
        [d.target.lng, d.target.lat],
        [r.peerLocation.lng, r.peerLocation.lat]
      ],
      strokeColor: color,
      strokeWeight: active ? 3 : 1.5,
      strokeOpacity: active ? 0.85 : 0.45,
      strokeStyle: active ? 'solid' : 'dashed'
    });
    line.setMap(map);

    const ratio = active ? 0.42 : 0.62;
    const mid = [d.target.lng + (r.peerLocation.lng - d.target.lng) * ratio, d.target.lat + (r.peerLocation.lat - d.target.lat) * ratio];
    const pill = new NS.Marker({
      position: mid,
      content: `<div style="background:${active ? color : '#ffffff'};color:${active ? '#fff' : color};border:1px solid ${color};padding:2px 6px;border-radius:10px;font-size:11px;white-space:nowrap">重叠系数 ${(r.jaccard * 100).toFixed(1)}%</div>`,
      offset: new NS.Pixel(-45, 10)
    });
    pill.setMap(map);

    const pm = new NS.Marker({
      position: [r.peerLocation.lng, r.peerLocation.lat],
      label: { content: r.peerQuery.replace(/^深圳/, ''), offset: i === 0 ? new NS.Pixel(12, -24) : new NS.Pixel(-104, -24) }
    });
    pm.setMap(map);
  });

  map.setFitView(fitItems, true, [80, 80, 70, 70]);
}

function renderSvgMap(d) {
  const W = 800;
  const H = 440;
  const pts = [d.target, ...d.relations.map((r) => ({ lng: r.peerLocation.lng, lat: r.peerLocation.lat }))];
  const meanLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
  const cosLat = Math.cos((meanLat * Math.PI) / 180);
  const radDeg = ((d.radius || 1500) / 111320) * 1.4;
  const minLng = Math.min(...pts.map((p) => p.lng)) - radDeg / Math.max(0.5, cosLat);
  const maxLng = Math.max(...pts.map((p) => p.lng)) + radDeg / Math.max(0.5, cosLat);
  const minLat = Math.min(...pts.map((p) => p.lat)) - radDeg;
  const maxLat = Math.max(...pts.map((p) => p.lat)) + radDeg;
  const project = (lng, lat) => ({
    x: 40 + ((lng - minLng) / (maxLng - minLng)) * (W - 80),
    y: 35 + ((maxLat - lat) / (maxLat - minLat)) * (H - 70)
  });
  const rPx = ((d.radius || 1500) / 111320 / (maxLat - minLat)) * (H - 70);

  let svg = `<rect width="${W}" height="${H}" fill="#f1f5f9" rx="6"/>`;
  d.relations.forEach((r, i) => {
    const color = PEER_COLORS[i % PEER_COLORS.length];
    const c = project(r.peerLocation.lng, r.peerLocation.lat);
    const t = project(d.target.lng, d.target.lat);
    svg += `<line x1="${t.x}" y1="${t.y}" x2="${c.x}" y2="${c.y}" stroke="${color}" stroke-dasharray="5 4" stroke-width="2"/>`;
    svg += `<circle cx="${c.x}" cy="${c.y}" r="${rPx}" fill="${color}" fill-opacity="${i === state.selectedPeer ? 0.18 : 0.09}" stroke="${color}" stroke-width="2"/>`;
    svg += `<text x="${c.x + 8}" y="${c.y - 8}" class="label">${esc(r.peerQuery)} · J=${pct1(r.jaccard)}</text>`;
  });
  const t0 = project(d.target.lng, d.target.lat);
  svg += `<circle cx="${t0.x}" cy="${t0.y}" r="${rPx}" fill="${TARGET_COLOR}" fill-opacity="0.1" stroke="${TARGET_COLOR}" stroke-width="2.5"/>`;
  svg += `<text x="${t0.x + 8}" y="${t0.y - 8}" class="label">目标·${esc(d.target.query)}</text>`;
  svg += `<text x="20" y="${H - 14}" class="label-sm">SVG 示意（圆圈面积按采样半径等比绘制，非精确路网投影）</text>`;
  $('#map').innerHTML = `<svg id="map-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:100%">${svg}</svg>`;
}

/* ---------------- 分享与导出 ---------------- */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制到剪贴板');
  } catch {
    window.prompt('请复制以下内容：', text);
  }
}

async function shareAnalysis() {
  const d = state.analysis;
  if (!d) return;
  const url = d.id ? `${location.origin}/?plan=${encodeURIComponent(d.id)}` : location.href.split('?')[0];
  try {
    history.replaceState(null, '', d.id ? `?plan=${encodeURIComponent(d.id)}` : location.pathname);
  } catch {
    /* ignore */
  }

  let mask = $('#share-modal-mask');
  if (!mask) {
    mask = document.createElement('div');
    mask.id = 'share-modal-mask';
    mask.className = 'share-modal-mask';
    document.body.appendChild(mask);
  }
  const amapBlock = d.shareUrl
    ? `<div class="share-block">
        <div class="share-block-title">高德地图商圈点位图（MCP 生成）</div>
        <div class="share-url-text">${esc(d.shareUrl)}</div>
        <div class="share-actions">
          <a class="ghost link" href="${esc(d.shareUrl)}" target="_blank" rel="noreferrer">打开高德地图</a>
          <button class="ghost" id="copy-map-token">复制地图口令</button>
        </div>
        <p class="share-note">amapuri:// 口令适用于安装了高德地图 App 的手机；电脑端请分享上方网页报告。</p>
      </div>`
    : '';
  mask.innerHTML = `<div class="share-modal">
    <div class="share-modal-head"><h3>分享分析结果</h3><button class="icon-btn" id="close-share-modal">×</button></div>
    <div class="share-block">
      <div class="share-block-title">只读报告链接（打开不重新消耗积分）</div>
      <div class="share-url-text">${esc(url)}</div>
      <div class="share-actions">
        <a class="ghost link" href="${esc(url)}" target="_blank" rel="noreferrer">预览只读页</a>
        <button class="ghost" id="copy-report-url">复制报告链接</button>
      </div>
    </div>
    ${amapBlock}
  </div>`;
  mask.hidden = false;
  $('#close-share-modal').onclick = () => {
    mask.hidden = true;
  };
  mask.onclick = (e) => {
    if (e.target === mask) mask.hidden = true;
  };
  $('#copy-report-url').onclick = () => copyText(url);
  const cm = $('#copy-map-token');
  if (cm && d.shareUrl) cm.onclick = () => copyText(d.shareUrl);
}

function exportCsv() {
  const d = state.analysis;
  if (!d || !d.relations) return;
  const header = [
    '目标商圈', '对标商圈', '统计日期', '采样半径(米)',
    '目标设备数', '对标设备数', '合并去重并集设备数', '共同到访设备数',
    '目标交叉到访率(同期也到对标)', '对标交叉到访率(同期也到目标)', '重叠系数Jaccard',
    '目标独有设备数', '目标独有占比', '中心距离(km)', '采样圆几何重叠占比',
    '年龄相似度', '消费相似度', '综合画像相似度', '关系类型', '公交耗时(分钟)', '驾车耗时(分钟)', '公交可达分层', '可达性说明'
  ];
  const rows = d.relations.map((r) => {
    const cm = r.commute || {};
    return [
      d.target.query, r.peerQuery, d.profileDate, d.radius,
      r.targetPopulation, r.peerPopulation, r.unionPopulation, r.overlapDevices,
      pct1(r.rateOfTarget), pct1(r.rateOfPeer), pct1(r.jaccard),
      r.targetOnlyDevices, pct1(r.targetOnlyShare), r.centerDistanceKm, pct1(r.circleOverlapShare),
      pct1(r.ageSimilarity), pct1(r.consumptionSimilarity), pct1(r.similarity), r.name,
      cm.transitMinutes != null ? Math.round(cm.transitMinutes) : '', cm.driveMinutes != null ? Math.round(cm.driveMinutes) : '', r.reachTag || '', r.reachMeaning || ''
    ];
  });
  const csv = [header, ...rows].map((row) => row.map((c) => `"${String(c == null ? '' : c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `客源重叠明细-${(d.target.query || '商圈').slice(0, 20)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------------- 历史与提示 ---------------- */

async function loadHistory() {
  try {
    const data = await api('/api/plans');
    state.plans = data.plans || [];
    $('#history-count').textContent = String(state.plans.length);
    renderHistoryList();
  } catch {
    /* ignore */
  }
}

function renderHistoryList() {
  const list = $('#drawer-list');
  if (!state.plans.length) {
    list.innerHTML = '<div class="drawer-empty">暂无测算记录</div>';
    return;
  }
  list.innerHTML = state.plans
    .map((p) => {
      const active = state.analysis && state.analysis.id === p.id ? ' active' : '';
      return `<div class="record-item${active}" data-plan-id="${esc(p.id)}">
        <div class="record-top"><span class="record-title">${esc(p.query || p.address || '商圈对比')}</span><span class="record-time">${esc(formatTime(p.createdAt))}</span></div>
        <div class="record-meta">
          <span>目标 <b>${fmt(p.population)}</b> 设备</span>
          <span>半径 <b>${((p.radius || 1500) / 1000).toFixed(1)}km</b></span>
          <span>最高 J <b>${p.topJaccard != null ? pct1(p.topJaccard) : '—'}</b></span>
        </div>
      </div>`;
    })
    .join('');
  list.querySelectorAll('.record-item').forEach((el) => {
    el.addEventListener('click', () => loadRecord(el.dataset.planId).catch((err) => toast(err.message)));
  });
}

function openAiDrawer() {
  $('#ai-mask').hidden = false;
  $('#ai-drawer').classList.add('open');
  $('#ai-drawer').setAttribute('aria-hidden', 'false');
  setTimeout(() => {
    const el = $('#agent-input');
    if (el) el.focus();
  }, 220);
}

function closeAiDrawer() {
  $('#ai-mask').hidden = true;
  $('#ai-drawer').classList.remove('open');
  $('#ai-drawer').setAttribute('aria-hidden', 'true');
}

function openDrawer() {
  $('#drawer-mask').hidden = false;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  renderHistoryList();
}

function closeDrawer() {
  $('#drawer-mask').hidden = true;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

let toastTimer = null;
function toast(message) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

init();
