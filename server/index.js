'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');

// 轻量 .env 加载：必须在加载业务模块之前执行，确保模块级配置读到环境变量
function loadEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnv();

const routes = require('./routes');
const amap = require('./amap');
const qianyu = require('./qianyu');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable('x-powered-by');
app.set('trust proxy', 1);
// 开发期禁用缓存，避免改样式后看到旧页面
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.use('/api', routes);

app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if ((err.statusCode || 500) >= 500) console.error('[error]', err);
  res.status(err.statusCode || 500).json({ error: err.message || 'internal error' });
});

app.listen(PORT, () => {
  console.log('');
  console.log('  区域人群流向与机会诊断');
  console.log(`  http://localhost:${PORT}`);
  console.log(`  高德 Web 服务 Key: ${amap.isConfigured() ? '已配置' : '未配置（Web API 不可用）'}`);
  console.log(`  千舆开放 API:     ${qianyu.isConfigured() ? '已配置' : '未配置（客群诊断不可用）'}`);
  console.log('');
});