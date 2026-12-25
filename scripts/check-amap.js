'use strict';

/**
 * 验证高德 Web 服务 Key 在当前作品所用接口上是否可用。
 * 用法：node scripts/check-amap.js（只调免费配额接口，不消耗千舆积分）
 */

const fs = require('fs');
const path = require('path');

function loadEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnv();

const amap = require('../server/amap');
const logger = require('../server/logger');

(async () => {
  if (!amap.isConfigured()) {
    console.log('未配置 AMAP_WEB_KEY，跳过。');
    return;
  }

  const checks = [
    ['POI 关键字定位（兴趣点优先）', () => amap.geocode('深圳大运中心', '深圳')],
    ['门牌地理编码兜底', () => amap.get('/v3/geocode/geo', { address: '北京市朝阳区阜通东大街6号' })],
    ['跨城市 POI 定位（北京）', () => amap.geocode('北京三里屯太古里', '北京')],
    [
      '周边 POI 数量',
      () => amap.get('/v3/place/around', { location: '114.087405,22.543854', radius: 1500, types: '050000', offset: 5, page: 1 })
    ]
  ];

  for (const [name, fn] of checks) {
    try {
      const result = await fn();
      const summary = result && result.formattedAddress ? result.formattedAddress : result && result.count != null ? `count=${result.count}` : 'OK';
      console.log(`✓ ${name}: ${summary}`);
    } catch (err) {
      console.log(`✗ ${name}: ${err.message}`);
    }
  }

  console.log('\n最近调用日志条数：', logger.list(50).length);
})();
