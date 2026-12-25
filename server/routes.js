'use strict';

const express = require('express');
const amap = require('./amap');
const mcp = require('./mcp');
const logger = require('./logger');
const store = require('./store');
const { runCompetition, COMP_STEP_ORDER, classifyRelation, buildDeterministicNarrative } = require('./overlap');
const { runAgentTurn } = require('./agent');
const presets = require('./presets');
const jobManager = require('./jobs');
const llm = require('./llm');

const router = express.Router();
const rateBuckets = new Map();

function parseRadius(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1500;
  return Math.max(500, Math.min(5000, Math.round(n)));
}

function isAdmin(req) {
  const token = process.env.ADMIN_TOKEN;
  if (token) return req.get('x-admin-token') === token;
  return process.env.NODE_ENV !== 'production';
}

function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  res.status(403).json({ error: '该管理操作未对公网开放' });
  return false;
}

function checkRateLimit(req, res, limit = 20, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const list = (rateBuckets.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) {
    rateBuckets.set(ip, list);
    res.status(429).json({ error: '操作较频繁，请稍后再试；预置案例与历史记录仍可正常查看' });
    return false;
  }
  list.push(now);
  rateBuckets.set(ip, list);
  return true;
}

function saveCompetitionRecord(result) {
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

/* ---------------- 基础与日志 ---------------- */

router.get('/health', (req, res) => {
  res.json({
    ok: true,
    time: new Date().toISOString(),
    dataSources: {
      amapWeb: { configured: amap.isConfigured() },
      amapMcp: { configured: mcp.isConfigured() },
      qianyu: { configured: Boolean(process.env.QY_TOKEN) },
      llm: { configured: llm.isConfigured(), model: process.env.LLM_MODEL || 'LongCat-2.5' }
    }
  });
});

router.get('/config', (req, res) => {
  res.json({
    amapJsKey: process.env.AMAP_JS_KEY || null,
    amapJsSecurityCode: process.env.AMAP_JS_SECURITY_CODE || null
  });
});

router.get('/log', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  res.json({ logs: logger.list(limit) });
});

router.post('/log/reset', (req, res) => {
  if (!requireAdmin(req, res)) return;
  logger.reset();
  res.json({ ok: true });
});

/* ---------------- 历史与只读分享 ---------------- */

router.get('/plans', (req, res) => {
  res.json({ plans: store.list() });
});

router.get('/plans/:id', (req, res) => {
  const record = store.get(req.params.id);
  if (!record || !record.data || record.data.mode !== 'competition-overlap') {
    return res.status(404).json({ error: '记录不存在或格式过旧' });
  }
  res.json(record);
});

router.delete('/plans/:id', (req, res) => {
  if (!requireAdmin(req, res)) return;
  const ok = store.remove(req.params.id);
  if (!ok) return res.status(404).json({ error: '记录不存在' });
  res.json({ ok: true });
});

/* ---------------- 客源重叠测算与 LongCat Agent ---------------- */

router.get('/competition/presets', (req, res) => {
  res.json({
    presets: presets.PRESETS.map((p) => ({
      id: p.id,
      label: p.label,
      shortLabel: p.shortLabel,
      description: p.description,
      target: p.target,
      peers: p.peers,
      radius: p.radius
    }))
  });
});

router.get('/competition/presets/:id', async (req, res, next) => {
  try {
    const result = await presets.getPresetResult(req.params.id, { save: true });
    if (!result) return res.status(404).json({ error: '预置案例不存在' });
    res.set('X-Snapshot-Mode', 'preset');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/competition/jobs', (req, res, next) => {
  try {
    if (!checkRateLimit(req, res)) return;
    const body = req.body || {};
    const target = body.target;
    const peers = Array.isArray(body.peers) ? body.peers.filter(Boolean).slice(0, 2) : [];
    if (!target || !peers.length) return res.status(400).json({ error: '请填写 1 个目标区域和 1–2 个对标商圈' });
    const radius = parseRadius(body.radius);
    const thresholds = body.thresholds && typeof body.thresholds === 'object' ? body.thresholds : undefined;
    const dedupeKey = JSON.stringify([target, peers, radius, thresholds || null]);

    const { job, reused } = jobManager.startJob({
      type: 'competition',
      dedupeKey,
      maxRunning: 3,
      traceTotal: COMP_STEP_ORDER.length,
      runner: async (j, update) => {
        const result = await runCompetition({
          target,
          peers,
          radius,
          thresholds,
          onUpdate: (trace, currentName) => update({ trace, currentStep: currentName })
        });
        saveCompetitionRecord(result);
        update({ analysis: result });
      }
    });
    res.status(202).json({ jobId: job.id, status: job.status, reused });
  } catch (err) {
    next(err);
  }
});

// 本地阈值重判：复用已保存的真实指标按新阈值重新分类（0 千舆积分）
router.post('/competition/reclassify', (req, res, next) => {
  try {
    if (!checkRateLimit(req, res)) return;
    const body = req.body || {};
    const record = store.get(String(body.analysisId || ''));
    if (!record || !record.data || record.data.mode !== 'competition-overlap') {
      return res.status(404).json({ error: '分析记录不存在，请重新测算' });
    }
    const base = record.data;
    const baseTh = base.thresholds || { highJaccard: 0.4, midJaccard: 0.2, highSimilarity: 0.95 };
    const raw = body.thresholds || {};
    const clamp01 = (v, dft) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(0.95, Math.max(0.05, Math.round(n * 100) / 100)) : dft;
    };
    const thresholds = {
      highJaccard: clamp01(raw.highJaccard, baseTh.highJaccard),
      midJaccard: clamp01(raw.midJaccard, baseTh.midJaccard),
      highSimilarity: clamp01(raw.highSimilarity, baseTh.highSimilarity)
    };
    if (thresholds.midJaccard >= thresholds.highJaccard) {
      return res.status(400).json({ error: '中重叠阈值必须小于高重叠阈值' });
    }

    const updated = {
      ...base,
      thresholds,
      relations: (base.relations || []).map((r) => ({ ...r, ...classifyRelation(r.jaccard, r.similarity, thresholds) }))
    };
    updated.narrative = buildDeterministicNarrative(updated);
    delete updated.id;
    delete updated.createdAt;
    saveCompetitionRecord(updated);
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

router.post('/agent/jobs', (req, res, next) => {
  try {
    if (!checkRateLimit(req, res)) return;
    const body = req.body || {};
    const message = String(body.message || '').trim().slice(0, 600);
    if (!message) return res.status(400).json({ error: '请输入业务问题' });
    const sessionId = body.sessionId ? String(body.sessionId) : undefined;

    const { job } = jobManager.startJob({
      type: 'agent',
      maxRunning: 3,
      traceTotal: null,
      runner: async (j, update) => {
        const out = await runAgentTurn({
          sessionId,
          message,
          onEvent: ({ trace, currentStep, analysis }) => update({ trace, currentStep, analysis: analysis || j.analysis })
        });
        const finalAnalysis = out.analysis || j.analysis || null;
        if (finalAnalysis && finalAnalysis.id && out.reply) {
          finalAnalysis.aiReply = out.reply;
          finalAnalysis.aiMeta = out.meta || null;
          store.patchData(finalAnalysis.id, { aiReply: out.reply, aiMeta: out.meta || null });
        }
        update({
          analysis: finalAnalysis,
          reply: out.reply,
          sessionId: out.sessionId,
          meta: out.meta
        });
      }
    });
    res.status(202).json({ jobId: job.id, status: job.status });
  } catch (err) {
    next(err);
  }
});

router.get('/jobs/:id', (req, res) => {
  const job = jobManager.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: '任务不存在或已过期' });
  res.json(jobManager.publicJob(job));
});

module.exports = router;
