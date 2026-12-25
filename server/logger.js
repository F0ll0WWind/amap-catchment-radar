'use strict';

/**
 * 调用日志：给评委看「作品确实调用了高德/千舆能力」。
 * 只保留最近 N 条，避免内存无限增长。
 */
const MAX = 1000;
const entries = [];

function log(entry) {
  const row = {
    ts: new Date().toISOString(),
    provider: entry.provider || 'unknown',
    method: entry.method || 'GET',
    endpoint: entry.endpoint || '',
    status: entry.status == null ? 'ok' : entry.status,
    ms: entry.ms == null ? null : Math.round(entry.ms),
    detail: entry.detail || '',
    ...entry
  };
  entries.push(row);
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  return row;
}

function list(limit = 100) {
  return entries.slice(-limit).reverse();
}

function reset() {
  entries.length = 0;
}

module.exports = { log, list, reset };