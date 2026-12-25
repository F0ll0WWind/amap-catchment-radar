'use strict';

/**
 * 轻量内存异步任务管理器：支持进度回调、相同任务并发去重、全局并发上限与过期清理。
 */

const jobs = new Map();
const activeByKey = new Map();

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function runningCount() {
  let n = 0;
  for (const j of jobs.values()) if (j.status === 'running') n += 1;
  return n;
}

function startJob({ type, dedupeKey, maxRunning = 3, traceTotal = null, runner }) {
  const fullKey = dedupeKey ? `${type}:${dedupeKey}` : null;
  if (fullKey) {
    const oldId = activeByKey.get(fullKey);
    const old = oldId ? jobs.get(oldId) : null;
    if (old && old.status === 'running') return { job: old, reused: true };
  }
  if (runningCount() >= maxRunning) {
    throw httpError('当前同时运行的实时任务较多，请 1 分钟后重试', 429);
  }

  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const job = {
    id,
    type,
    key: fullKey,
    status: 'running',
    currentStep: '任务已启动',
    trace: [],
    traceTotal,
    analysis: null,
    reply: null,
    sessionId: null,
    meta: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  jobs.set(id, job);
  if (fullKey) activeByKey.set(fullKey, id);

  // 清理最老的历史完成记录，防止长期运行内存膨胀
  if (jobs.size > 200) {
    const done = [...jobs.values()].filter((j) => j.status !== 'running').sort((a, b) => a.updatedAt - b.updatedAt);
    for (const old of done) {
      if (jobs.size <= 150) break;
      jobs.delete(old.id);
    }
  }

  const update = (patch = {}) => {
    Object.assign(job, patch);
    job.updatedAt = Date.now();
  };

  setImmediate(async () => {
    try {
      await runner(job, update);
      job.status = 'done';
      job.currentStep = '已完成';
    } catch (err) {
      job.status = 'error';
      job.error = err.message || '任务执行失败';
    } finally {
      job.updatedAt = Date.now();
      if (fullKey && activeByKey.get(fullKey) === id) activeByKey.delete(fullKey);
    }
  });

  return { job, reused: false };
}

function getJob(id) {
  return jobs.get(id) || null;
}

function publicJob(job) {
  if (!job) return null;
  const payload = {
    jobId: job.id,
    type: job.type,
    status: job.status,
    currentStep: job.currentStep,
    trace: job.trace || [],
    doneSteps: (job.trace || []).length,
    totalSteps: job.traceTotal || null,
    sessionId: job.sessionId || null
  };
  if (job.analysis) payload.analysis = job.analysis;
  if (job.status === 'done') {
    if (job.reply != null) payload.reply = job.reply;
    if (job.meta) payload.meta = job.meta;
  }
  if (job.status === 'error') payload.error = job.error || '任务失败';
  return payload;
}

module.exports = { startJob, getJob, publicJob };
