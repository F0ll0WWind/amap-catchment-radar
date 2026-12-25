'use strict';

/**
 * 高德开放平台 Web 服务 API 封装。
 * Key 从环境变量 AMAP_WEB_KEY 读取，绝不暴露到前端或写入日志。
 * 全局节流 + QPS 自动退避重试 + 参数清洗 + 结果缓存。
 */

const logger = require('./logger');

const BASE = 'https://restapi.amap.com';
const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const LONG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_REQUEST_GAP_MS = Number(process.env.AMAP_MIN_GAP_MS) || 400;
const MAX_QPS_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextRequestAt = 0;
let rateTail = Promise.resolve();

function getKey() {
  return process.env.AMAP_WEB_KEY || '';
}

function isConfigured() {
  return Boolean(getKey());
}

function cleanParams(params) {
  return Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttl) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttl) {
  cache.set(key, { at: Date.now(), value, ttl });
}

// 所有高德 Web REST 请求共用一个节流队列，避免并发/连续请求触发 QPS 限制
function scheduleRequest() {
  const turn = rateTail.then(async () => {
    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs > 0) await sleep(waitMs);
    nextRequestAt = Date.now() + MIN_REQUEST_GAP_MS;
  });
  rateTail = turn.catch(() => {});
  return turn;
}

async function get(path, params = {}, options = {}) {
  const key = getKey();
  if (!key) throw new Error('AMAP_WEB_KEY 未配置');
  const clean = cleanParams(params);
  const query = new URLSearchParams({ ...clean, key });
  const url = `${BASE}${path}?${query.toString()}`;
  const cacheKey = `${path}?${new URLSearchParams(clean).toString()}`;
  const ttl = path.startsWith('/v3/weather') ? CACHE_TTL_MS : LONG_CACHE_TTL_MS;
  if (!options.noCache) {
    const hit = cacheGet(cacheKey);
    if (hit) {
      logger.log({ provider: 'amap', method: 'GET', endpoint: path, status: 'cache', ms: 0, detail: '缓存命中' });
      return hit;
    }
  }

  for (let attempt = 0; ; attempt += 1) {
    await scheduleRequest();
    const started = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      const data = await res.json();
      const info = data && data.info ? String(data.info) : '';
      const isQpsError = /CUQPS_HAS_EXCEEDED_THE_LIMIT|QPS_HAS_EXCEEDED/i.test(info);

      if (!res.ok || data.status !== '1') {
        if (isQpsError && attempt < MAX_QPS_RETRIES) {
          logger.log({
            provider: 'amap',
            method: 'GET',
            endpoint: path,
            status: 'retry',
            ms: Date.now() - started,
            detail: `触发 QPS 限流，第 ${attempt + 1} 次退避重试`
          });
          await sleep(1200 * (attempt + 1));
          continue;
        }
        logger.log({
          provider: 'amap',
          method: 'GET',
          endpoint: path,
          status: info || res.status,
          ms: Date.now() - started,
          detail: options.detail || ''
        });
        throw new Error(`高德接口返回异常: ${info || res.status}`);
      }

      logger.log({
        provider: 'amap',
        method: 'GET',
        endpoint: path,
        status: 200,
        ms: Date.now() - started,
        detail: options.detail || ''
      });
      if (!options.noCache) cacheSet(cacheKey, data, ttl);
      return data;
    } catch (err) {
      if (err.message && err.message.startsWith('高德接口返回异常:')) throw err;
      logger.log({
        provider: 'amap',
        method: 'GET',
        endpoint: path,
        status: 'error',
        ms: Date.now() - started,
        detail: String(err.message || err)
      });
      throw err;
    }
  }
}

const CITY_HINTS = [
  '北京', '上海', '天津', '重庆', '深圳', '广州', '杭州', '成都', '武汉', '南京',
  '苏州', '西安', '长沙', '郑州', '青岛', '沈阳', '大连', '厦门', '宁波', '佛山',
  '东莞', '合肥', '济南', '福州', '昆明', '哈尔滨', '长春', '南昌', '贵阳', '南宁',
  '兰州', '太原', '石家庄', '海口', '乌鲁木齐', '呼和浩特', '银川', '西宁', '拉萨',
  '珠海', '惠州', '中山', '无锡', '常州', '温州', '泉州', '三亚'
];

function extractCityHint(address) {
  const text = String(address || '').trim();
  const m = text.match(/([\u4e00-\u9fa5]{2,6}市)/);
  if (m) return m[1];
  return CITY_HINTS.find((c) => text.startsWith(c) || text.includes(c)) || undefined;
}

function textOf(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(' ');
  return value == null ? '' : String(value);
}

/**
 * 地址/商圈解析：地标优先走高德关键字 POI 搜索（返回精确兴趣点与 poiId），
 * 门牌号等结构化地址回退到地理编码。不再默认写死任何城市。
 */
async function geocode(address, city) {
  const hintCity = city || extractCityHint(address);
  try {
    const placeData = await get('/v3/place/text', {
      keywords: address,
      city: hintCity || undefined,
      citylimit: hintCity ? 'true' : undefined,
      offset: 5,
      page: 1,
      extensions: 'all'
    });
    const candidates = (placeData.pois || []).filter((p) => p && p.location);
    if (candidates.length) {
      const allowTransport = /(站|机场|地铁|公交|客运|码头)/.test(address);
      const ranked = candidates.map((p, idx) => {
        const code = String(p.typecode || '');
        let score = (5 - idx) * 10;
        if (code.startsWith('15') && !allowTransport) score -= 60;
        if (p.name === address) score += 30;
        else if (p.name.includes(address) || address.includes(p.name)) score += 15;
        return { p, score };
      });
      ranked.sort((a, b) => b.score - a.score);
      const p = ranked[0].p;
      const [lng, lat] = String(p.location).split(',').map(Number);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        const region = [p.pname, p.cityname, p.adname]
          .map(textOf)
          .filter((x, i, arr) => x && arr.indexOf(x) === i)
          .join('');
        return {
          lng,
          lat,
          formattedAddress: `${region}${p.name}` || p.name,
          adcode: textOf(p.adcode),
          city: textOf(p.cityname) || hintCity || '',
          district: textOf(p.adname),
          province: textOf(p.pname),
          level: '兴趣点',
          poiId: p.id
        };
      }
    }
  } catch (err) {
    if (!err.message || !err.message.includes('ENGINE_RESPONSE_DATA_ERROR')) throw err;
  }

  let data;
  try {
    data = await get('/v3/geocode/geo', { address, city: hintCity || undefined });
  } catch (err) {
    if (err.message && err.message.includes('ENGINE_RESPONSE_DATA_ERROR')) return null;
    throw err;
  }
  const g = data.geocodes && data.geocodes[0];
  if (!g) return null;
  const [lng, lat] = String(g.location).split(',').map(Number);
  return {
    lng,
    lat,
    formattedAddress: g.formatted_address,
    adcode: g.adcode,
    city: g.city,
    district: g.district,
    province: g.province,
    level: g.level
  };
}

module.exports = { isConfigured, get, geocode, extractCityHint };
