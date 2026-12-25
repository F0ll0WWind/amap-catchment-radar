'use strict';

/**
 * 高德千舆开放 API 客户端。
 *
 * 接口形态：POST 提交异步任务 -> GET /task/status 轮询 -> GET /task/result 取结果。
 * 单次客群画像任务实测耗时约 1–2 分钟，因此：
 *   1) 结果写入 data/qianyu-cache.json，按 venueId 缓存 24 小时；
 *   2) 前端默认不启用，勾选「使用千舆客群」才调用，避免无谓消耗积分。
 *
 * 鉴权：HTTP 头 key（不是 Authorization）。
 */

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DEFAULT_PROFILE_DATE = '20261217';
const CACHE_FILE = path.join(__dirname, '..', 'data', 'qianyu-cache.json');
// 客群查询的是固定历史日期快照，缓存默认保留 30 天，覆盖评审期（可用环境变量调整）
const CACHE_TTL = Number(process.env.QY_CACHE_TTL_HOURS || 30 * 24) * 60 * 60 * 1000;
const inflight = new Map();

function getBase() {
  return (process.env.QY_API_BASE || 'https://aicloud.amap.com/rest/api/qianyu').replace(/\/$/, '');
}

function getProfileDate() {
  return process.env.QY_PROFILE_DATE || DEFAULT_PROFILE_DATE;
}

function isConfigured() {
  return Boolean(process.env.QY_TOKEN);
}

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeCache(data) {
  try {
    const tmp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, CACHE_FILE);
  } catch (err) {
    logger.log({ provider: 'qianyu', method: 'CACHE', endpoint: 'write', status: 'error', detail: err.message });
  }
}

function isCacheEntryUsable(hit, now = Date.now(), ttl = CACHE_TTL, expectedProfileDate) {
  if (!hit || !Number.isFinite(hit.at) || now - hit.at > ttl) return false;
  if (expectedProfileDate && (hit.profileDate || DEFAULT_PROFILE_DATE) !== expectedProfileDate) return false;
  return true;
}

function cacheGet(venueId) {
  const hit = readCache()[venueId];
  return isCacheEntryUsable(hit, Date.now(), CACHE_TTL, getProfileDate()) ? hit : null;
}

function withInflight(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const promise = Promise.resolve()
    .then(fn)
    .finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

function headers() {
  return { key: process.env.QY_TOKEN, 'Content-Type': 'application/json' };
}

const USAGE_FILE = path.join(__dirname, '..', 'data', 'qianyu-usage.json');

function consumeSubmitBudget() {
  const raw = process.env.QY_DAILY_SUBMIT_LIMIT;
  const limit = raw === undefined || raw === '' ? 150 : Number(raw);
  if (!Number.isFinite(limit) || limit < 0) return;
  const today = new Date().toISOString().slice(0, 10);
  let state = { date: today, count: 0 };
  try {
    const saved = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    if (saved && saved.date === today) state = saved;
  } catch {
    /* 首次使用无文件 */
  }
  if (state.count >= limit) {
    const err = new Error(`今日实时千舆新任务额度已达上限（${limit} 次提交），请查看已缓存区域或明日再试`);
    err.statusCode = 429;
    throw err;
  }
  state.count += 1;
  try {
    fs.writeFileSync(USAGE_FILE, JSON.stringify(state));
  } catch {
    /* 预算计数落盘失败不阻断正常请求 */
  }
}

async function post(endpoint, body) {
  if (endpoint.startsWith('/task/submit/')) consumeSubmitBudget();
  const started = Date.now();
  const res = await fetch(`${getBase()}${endpoint}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const json = await res.json().catch(() => null);
  logger.log({
    provider: 'qianyu',
    method: 'POST',
    endpoint,
    status: res.ok && json && json.code === 0 ? 200 : json ? json.code : res.status,
    ms: Date.now() - started,
    detail: '提交异步任务'
  });
  return json;
}

async function get(endpoint, params = {}) {
  const query = new URLSearchParams(params).toString();
  const started = Date.now();
  const res = await fetch(`${getBase()}${endpoint}${query ? `?${query}` : ''}`, {
    headers: headers(),
    signal: AbortSignal.timeout(20000)
  });
  const json = await res.json().catch(() => null);
  logger.log({
    provider: 'qianyu',
    method: 'GET',
    endpoint,
    status: res.ok && json && json.code === 0 ? 200 : json ? json.code : res.status,
    ms: Date.now() - started,
    detail: '查询任务'
  });
  return json;
}

function parsePercentMap(raw) {
  // "地铁:42.19%,驾车:21.94%,..." -> { 地铁: 0.4219, ... }
  // 名称里可能带括号（如 "大运(B0HGJSIXKC)"），用最后一个冒号切分
  const out = {};
  if (!raw) return out;
  for (const part of String(raw).split(',')) {
    const idx = part.lastIndexOf(':');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name || !value) continue;
    const num = parseFloat(value.replace('%', ''));
    if (Number.isFinite(num)) out[name] = num / 100;
  }
  return out;
}

function parseShareObject(obj) {
  // {"19-24岁占比":"0.2157"} -> { "19-24岁": 0.2157 }
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const num = parseFloat(v);
    if (Number.isFinite(num)) out[k.replace(/占比$/, '')] = num;
  }
  return out;
}

function firstValue(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const key = Object.keys(obj)[0];
  return key ? String(obj[key]) : '';
}

function parseProfile(result) {
  const r = result || {};
  const overview = r['总览'] || {};
  const travel = r['工作日出行交通偏好'] || {};
  const daily = r['平日出行交通工具偏好'] || {};
  const car = r['是否有车'] || {};
  const age = r['年龄'] || {};
  const gender = r['性别'] || {};

  const travelShare = parsePercentMap(travel['各方式占比(方式:占比)']);
  const dailyShare = parsePercentMap(daily['各方式占比(方式:占比)']);

  const ageBuckets = {};
  for (const [k, v] of Object.entries(age)) {
    const num = parseFloat(v);
    if (Number.isFinite(num)) ageBuckets[k.replace('占比', '')] = num;
  }
  const genderShare = {};
  for (const [k, v] of Object.entries(gender)) {
    const num = parseFloat(v);
    if (Number.isFinite(num)) genderShare[k.replace('占比', '')] = num;
  }

  // 千舆口径 -> 本作品的出行方式口径
  const modeShare = {
    transit: travelShare['地铁'] || 0,
    drive: travelShare['驾车'] || 0,
    bus: travelShare['公交'] || 0,
    taxi: travelShare['出租车'] || 0,
    walk: travelShare['步行'] || 0,
    bike: travelShare['自行车'] || 0,
    train: travelShare['火车'] || 0
  };

  return {
    population: Number(overview['总设备数']) || null,
    travelShare,
    dailyShare,
    modeShare,
    hasCar: car['有车占比'] ? parseFloat(car['有车占比']) : null,
    ageBuckets,
    genderShare,
    consumption: parseShareObject(r['消费水平']),
    education: parseShareObject(r['学历']),
    housePrice: parseShareObject(r['居住房价等级']),
    phonePrice: parseShareObject(r['手机价位段']),
    phoneBrand: parsePercentMap(firstValue(r['手机品牌'])),
    residentBizAreas: parsePercentMap(firstValue(r['常驻商圈'])),
    activeBizAreas: parsePercentMap(firstValue(r['活跃商圈'])),
    residentCities: parsePercentMap(firstValue(r['常驻城市'])),
    residentProvinces: parsePercentMap(firstValue(r['常驻省份'])),
    rawFieldCount: Object.keys(r).length
  };
}

async function submitProfile({ lng, lat, radius }) {
  const res = await post('/task/submit/traffic-profile', {
    request: {
      area: { location: `${lng},${lat}`, radius },
      startTime: getProfileDate(),
      endTime: getProfileDate()
    }
  });
  if (!res || res.code !== 0 || !res.data || !res.data.taskId) {
    throw new Error(`千舆任务提交失败: ${res ? res.message : '无响应'}`);
  }
  return { taskId: res.data.taskId, taskType: res.data.taskType };
}

async function pollStatus(taskId, taskType, maxAttempts = 36, intervalMs = 5000) {
  for (let i = 0; i < maxAttempts; i += 1) {
    const res = await get('/task/status', { taskId, taskType });
    const d = res && res.data;
    if (d && d.status === 2) return { done: true, percent: d.percent };
    if (d && d.status === 3) throw new Error(`千舆任务失败: ${d.statusName}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('千舆任务超时（3 分钟）');
}

async function fetchResult(taskId, taskType) {
  const res = await get('/task/result', { taskId, taskType });
  if (!res || res.code !== 0 || !res.data) {
    throw new Error(`千舆结果获取失败: ${res ? res.message : '无响应'}`);
  }
  return res.data.result || {};
}

/**
 * 获取区域客群画像。
 * @param {{lng:number,lat:number,radius?:number,venueId?:string,force?:boolean}} options
 */
/**
 * 等时圈：从某点出发 N 分钟真实路网可达的 polygon。
 * 计费同客群：只有 submit 收费，status/result 免费。
 */
async function getIsochrone({ lng, lat, minutes = 15, venueId, force = false }) {
  if (!isConfigured()) {
    return { available: false, source: 'unconfigured', note: '未配置 QY_TOKEN' };
  }

  // 等时圈只取决于坐标和分钟数，不应因分析半径变化而重复提交
  const cacheKey = `iso:${lng.toFixed(4)},${lat.toFixed(4)}:${minutes}`;
  const legacyKey = venueId ? `iso:${venueId}:${minutes}` : null;
  const findCached = () => {
    const cache = readCache();
    for (const k of legacyKey ? [cacheKey, legacyKey] : [cacheKey]) {
      if (isCacheEntryUsable(cache[k])) return cache[k];
    }
    return null;
  };
  const fromCache = (hit) => ({
    available: true,
    source: 'qianyu',
    cached: true,
    polygon: hit.polygon,
    points: hit.points,
    minutes
  });

  if (!force) {
    const hit = findCached();
    if (hit) return fromCache(hit);
  }

  return withInflight(`iso:${cacheKey}`, async () => {
    if (!force) {
      const hit = findCached();
      if (hit) return fromCache(hit);
    }

    const started = Date.now();
    try {
      const submit = await post('/task/submit/isochrone', {
        request: { location: `${lng},${lat}`, travelTimeMinutes: minutes }
      });
      if (!submit || submit.code !== 0 || !submit.data || !submit.data.taskId) {
        throw new Error(`等时圈提交失败: ${submit ? submit.message : '无响应'}`);
      }
      const { taskId, taskType } = submit.data;
      await pollStatus(taskId, taskType);
      const result = await fetchResult(taskId, taskType);
      const polygon = result.polygon || '';
      const points = parsePolygon(polygon);

      const cache = readCache();
      cache[cacheKey] = { at: Date.now(), polygon, points, minutes };
      writeCache(cache);

      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'isochrone',
        status: 200,
        ms: Date.now() - started,
        detail: `${minutes} 分钟等时圈，${points.length} 个顶点`
      });

      return { available: true, source: 'qianyu', cached: false, polygon, points, minutes };
    } catch (err) {
      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'isochrone',
        status: 'error',
        ms: Date.now() - started,
        detail: err.message
      });
      return { available: false, source: 'error', statusCode: err.statusCode, note: `等时圈失败：${err.message}` };
    }
  });
}

function parsePolygon(polygon) {
  if (!polygon) return [];
  return String(polygon)
    .split(';')
    .map((pair) => {
      const [lng, lat] = pair.split(',').map(Number);
      return Number.isFinite(lng) && Number.isFinite(lat) ? { lng, lat } : null;
    })
    .filter(Boolean);
}

async function getAreaProfile(options = {}) {
  const { lng, lat, radius = 1500, venueId, force = false, strictLocation = false } = options;
  const expectedLocation = `${lng},${lat}`;

  if (!isConfigured()) {
    logger.log({
      provider: 'qianyu',
      method: 'GET',
      endpoint: 'traffic-profile',
      status: 'skipped',
      ms: 0,
      detail: '未配置 QY_TOKEN'
    });
    return {
      available: false,
      source: 'unconfigured',
      note: '未配置千舆开放 API（QY_TOKEN）'
    };
  }

  const matchHit = (hit) => {
    if (!isCacheEntryUsable(hit, Date.now(), CACHE_TTL, getProfileDate())) return null;
    if (strictLocation && (hit.location !== expectedLocation || Number(hit.radius) !== Number(radius))) return null;
    return hit;
  };
  const findCached = () => {
    const direct = venueId ? matchHit(readCache()[venueId]) : null;
    if (direct) return direct;
    if (strictLocation) {
      for (const hit of Object.values(readCache())) {
        if (hit && hit.profile && matchHit(hit)) return hit;
      }
    }
    return null;
  };
  const fromCache = (hit) => ({
    available: true,
    source: 'qianyu',
    cached: true,
    profile: hit.profile,
    note: '千舆客群（缓存）'
  });

  if (!force) {
    const hit = findCached();
    if (hit) {
      logger.log({
        provider: 'qianyu',
        method: 'GET',
        endpoint: 'traffic-profile',
        status: 'cache',
        ms: 0,
        detail: `命中缓存 ${venueId}`
      });
      return fromCache(hit);
    }
  }

  const inflightKey = `profile:${getProfileDate()}:${strictLocation ? expectedLocation : venueId || `${lng.toFixed(4)},${lat.toFixed(4)}`}:${radius}`;
  return withInflight(inflightKey, async () => {
    if (!force) {
      const hit = findCached();
      if (hit) return fromCache(hit);
    }

    const started = Date.now();
    try {
      const { taskId, taskType } = await submitProfile({ lng, lat, radius });
      await pollStatus(taskId, taskType);
      const result = await fetchResult(taskId, taskType);
      const profile = parseProfile(result);
      profile.taskId = taskId;

      if (venueId) {
        const cache = readCache();
        cache[venueId] = { at: Date.now(), profileDate: getProfileDate(), location: expectedLocation, radius: Number(radius), profile };
        writeCache(cache);
      }

      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'traffic-profile',
        status: 200,
        ms: Date.now() - started,
        detail: `客群画像完成，${profile.rawFieldCount} 个字段`
      });

      return {
        available: true,
        source: 'qianyu',
        cached: false,
        profile,
        note: `千舆客群：到访 ${profile.population ? profile.population.toLocaleString('zh-CN') : '—'} 设备`
      };
    } catch (err) {
      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'traffic-profile',
        status: 'error',
        ms: Date.now() - started,
        detail: err.message
      });
      return { available: false, source: 'error', statusCode: err.statusCode, note: `千舆调用失败：${err.message}` };
    }
  });
}

function normalizeCrowdLocations(locations = []) {
  return (locations || [])
    .map((l) => ({
      location: l.location ? String(l.location) : `${Number(l.lng)},${Number(l.lat)}`,
      radius: Math.min(5000, Math.max(100, Math.round(Number(l.radius) || 1500)))
    }))
    .sort((a, b) => {
      const sa = `${a.location}@${a.radius}`;
      const sb = `${b.location}@${b.radius}`;
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
}

function crowdCacheKey(locations, profileDate = getProfileDate()) {
  const norm = normalizeCrowdLocations(locations);
  return `crowd:${profileDate}:` + norm.map((l) => `${l.location}@${l.radius}`).join('|');
}

/**
 * 多地点合并去重画像（千舆 crowd-profile 异步任务）。
 * 返回与 traffic-profile 相同的画像结构，其中 总设备数 为多地点合并去重后的设备数。
 */
async function getCrowdProfile({ locations, force = false } = {}) {
  const descriptors = normalizeCrowdLocations(locations);
  if (descriptors.length < 2 || descriptors.length > 10) {
    return { available: false, source: 'invalid', statusCode: 400, note: '合并去重画像需要 2–10 个地点' };
  }
  if (!isConfigured()) {
    return { available: false, source: 'unconfigured', note: '未配置千舆开放 API（QY_TOKEN）' };
  }

  const cacheKey = crowdCacheKey(descriptors);
  const findCached = () => {
    const hit = readCache()[cacheKey];
    return isCacheEntryUsable(hit, Date.now(), CACHE_TTL, getProfileDate()) ? hit : null;
  };

  if (!force) {
    const hit = findCached();
    if (hit) return { available: true, source: 'qianyu', cached: true, profile: hit.profile, taskId: hit.profile.taskId };
  }

  return withInflight(cacheKey, async () => {
    if (!force) {
      const hit = findCached();
      if (hit) return { available: true, source: 'qianyu', cached: true, profile: hit.profile, taskId: hit.profile.taskId };
    }
    const started = Date.now();
    try {
      const requestLocations = descriptors.map((d) => ({ area: { location: d.location, radius: d.radius } }));
      const res = await post('/task/submit/crowd-profile', {
        request: {
          locations: requestLocations,
          startTime: getProfileDate(),
          endTime: getProfileDate()
        }
      });
      if (!res || res.code !== 0 || !res.data || !res.data.taskId) {
        throw new Error(`合并画像提交失败: ${res ? res.message : '无响应'}`);
      }
      const { taskId, taskType } = res.data;
      await pollStatus(taskId, taskType, 54, 5000);
      const result = await fetchResult(taskId, taskType);
      const profile = parseProfile(result);
      profile.taskId = taskId;

      const cache = readCache();
      cache[cacheKey] = { at: Date.now(), profileDate: getProfileDate(), locations: descriptors, profile };
      writeCache(cache);

      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'crowd-profile',
        status: 200,
        ms: Date.now() - started,
        detail: `合并去重画像完成，地点 ${descriptors.length} 个，去重设备 ${profile.population}`
      });
      return { available: true, source: 'qianyu', cached: false, taskId, taskType, profile };
    } catch (err) {
      logger.log({
        provider: 'qianyu',
        method: 'TASK',
        endpoint: 'crowd-profile',
        status: 'error',
        ms: Date.now() - started,
        detail: err.message
      });
      return { available: false, source: 'error', statusCode: err.statusCode, note: `合并画像失败：${err.message}` };
    }
  });
}

module.exports = {
  isConfigured,
  getAreaProfile,
  getIsochrone,
  getCrowdProfile,
  crowdCacheKey,
  normalizeCrowdLocations,
  parseProfile,
  parsePolygon,
  isCacheEntryUsable
};