'use strict';

/**
 * 高德 MCP Server 客户端（JSON-RPC 2.0 over Streamable HTTP）。
 * 复用高德 Web 服务 Key；响应兼容普通 JSON 与 SSE（data: ...）。
 * 当前用于生成带真实商圈点位的高德个人地图与导航唤起参数。
 */

const logger = require('./logger');

const ENDPOINT = 'https://mcp.amap.com/mcp';
const TIMEOUT_MS = 12000;

let protocolVersion = null;

function getKey() {
  return process.env.AMAP_WEB_KEY || '';
}

function isConfigured() {
  return Boolean(getKey());
}

function parseResponse(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const dataLines = trimmed.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    if (dataLines.length) {
      try {
        return JSON.parse(dataLines[dataLines.length - 1]);
      } catch {
        return null;
      }
    }
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

async function rpc(method, params = {}, id = 1) {
  const key = getKey();
  if (!key) throw new Error('AMAP_WEB_KEY 未配置');
  const url = `${ENDPOINT}?key=${encodeURIComponent(key)}`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const json = parseResponse(await res.text());
    const ok = res.ok && json && !json.error;
    logger.log({
      provider: 'amap-mcp',
      method: 'RPC',
      endpoint: method,
      status: ok ? 200 : json && json.error ? json.error.message || 'error' : res.status,
      ms: Date.now() - started,
      detail: ''
    });
    if (!ok) {
      const msg = json && json.error ? json.error.message : `HTTP ${res.status}`;
      throw new Error(`MCP ${method} 失败: ${msg}`);
    }
    return json.result;
  } catch (err) {
    logger.log({ provider: 'amap-mcp', method: 'RPC', endpoint: method, status: 'error', ms: Date.now() - started, detail: String(err.message || err) });
    throw err;
  }
}

async function ensureInit() {
  if (protocolVersion) return protocolVersion;
  const result = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'biz-area-overlap', version: '2.0.0' }
  });
  protocolVersion = result && result.protocolVersion ? result.protocolVersion : 'unknown';
  return protocolVersion;
}

async function callTool(name, args = {}) {
  await ensureInit();
  const result = await rpc('tools/call', { name, arguments: args }, 2);
  if (!result) return null;
  if (Array.isArray(result.content)) {
    const text = result.content.map((c) => c.text || '').join('');
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
  return result;
}

function personalMap({ orgName, points }) {
  if (!points || !points.length) throw new Error('personalMap 需要至少一个点');
  const lineList = [
    {
      title: orgName,
      pointInfoList: points.map((p) => ({ name: p.name, lon: p.lng, lat: p.lat, poiId: p.poiId || '' }))
    }
  ];
  return callTool('maps_schema_personal_map', { orgName, lineList });
}

function navi(lng, lat) {
  return callTool('maps_schema_navi', { lon: String(lng), lat: String(lat) });
}

let toolsListCache = null;
let toolsListPromise = null;

async function listTools({ force = false } = {}) {
  if (!force && toolsListCache) return toolsListCache;
  if (!force && toolsListPromise) return toolsListPromise;
  toolsListPromise = (async () => {
    await ensureInit();
    const result = await rpc('tools/list', {}, Date.now() % 100000000);
    const tools = (result && result.tools) || [];
    toolsListCache = tools;
    return tools;
  })().finally(() => {
    toolsListPromise = null;
  });
  return toolsListPromise;
}

module.exports = { isConfigured, callTool, listTools, personalMap, navi };
