'use strict';

/**
 * 验证千舆开放 API（异步任务链路）。
 * 用法：
 *   node scripts/check-qianyu.js            # 只测同步接口（地理编码）
 *   node scripts/check-qianyu.js --profile  # 再提交一次单地点客群画像（消耗积分）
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

const BASE = (process.env.QY_API_BASE || 'https://aicloud.amap.com/rest/api/qianyu').replace(/\/$/, '');
const KEY = process.env.QY_TOKEN;

const headers = { key: KEY, 'Content-Type': 'application/json' };

async function post(endpoint, body) {
  const started = Date.now();
  const res = await fetch(`${BASE}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const text = await res.text();
  const ms = Date.now() - started;
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  console.log(`POST ${endpoint}  ${res.status}  ${ms}ms`);
  return json;
}

async function get(endpoint, params = {}) {
  const query = new URLSearchParams(params).toString();
  const url = `${BASE}${endpoint}${query ? `?${query}` : ''}`;
  const started = Date.now();
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  const ms = Date.now() - started;
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  console.log(`GET  ${endpoint}  ${res.status}  ${ms}ms`);
  return json;
}

(async () => {
  if (!KEY) {
    console.log('未配置 QY_TOKEN，跳过。');
    return;
  }

  // 1. 同步接口：地理编码，验证 Key
  console.log('\n=== 1. 地理编码（验证 Key） ===');
  const geo = await post('/lbs/geo', {
    request: { address: '广东省深圳市龙岗区深圳大运中心' }
  });
  console.log(JSON.stringify(geo, null, 2).slice(0, 1200));

  if (!process.argv.includes('--profile')) {
    console.log('\n（未加 --profile，跳过客群画像，节省积分）');
    return;
  }

  // 2. 异步任务：单地点客群画像
  console.log('\n=== 2. 提交单地点客群画像 ===');
  const submit = await post('/task/submit/traffic-profile', {
    request: {
      area: { location: '114.216285,22.695974', radius: 1500 },
      startTime: '20261217',
      endTime: '20261217'
    }
  });
  console.log(JSON.stringify(submit, null, 2).slice(0, 1200));

  const taskId = submit && submit.data && submit.data.taskId;
  const taskType = submit && submit.data && submit.data.taskType;
  if (!taskId) {
    console.log('未拿到 taskId，结束。');
    return;
  }

  // 3. 轮询状态
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    const status = await get('/task/status', { taskId, taskType });
    const s = status && status.data ? `${status.data.status}/${status.data.phase}/${status.data.percent}%` : JSON.stringify(status).slice(0, 200);
    console.log(`  [${i + 1}] ${s}`);
    if (status && status.data && status.data.phase === 'DONE') break;
  }

  // 4. 取结果
  console.log('\n=== 4. 获取任务结果 ===');
  const result = await get('/task/result', { taskId, taskType });
  console.log(JSON.stringify(result, null, 2).slice(0, 3000));
})();