'use strict';

/**
 * 预生成全部预置案例的千舆缓存与本地快照（部署到云服务器后建议执行一次）。
 * 已缓存的项目自动命中缓存、不消耗新积分；未缓存的项目会真实提交千舆任务并落盘缓存。
 * 用法：npm run seed:presets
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

const presets = require('../server/presets');

(async () => {
  console.log('开始预生成预置案例缓存（未命中的区域会提交真实千舆任务，请确保积分充足）…');
  for (const p of presets.PRESETS) {
    const t0 = Date.now();
    const r = await presets.getPresetResult(p.id, { save: true });
    console.log(
      `✓ ${p.label}（${((Date.now() - t0) / 1000).toFixed(1)}s）：` +
        r.relations.map((m) => `${m.peerQuery} J=${(m.jaccard * 100).toFixed(1)}%`).join('，')
    );
  }
  console.log('全部预置快照已就绪，保存在 data/qianyu-cache.json 与 data/plans/。');
})().catch((err) => {
  console.error('预生成中断：', err.message);
  process.exitCode = 1;
});
