'use strict';

/**
 * LongCat / OpenAI 兼容大模型客户端（仅服务端使用）。
 * Key 只从环境变量读取，绝不写入日志或返回给前端。
 */

function getConfig() {
  let baseUrl = (process.env.LLM_BASE_URL || 'https://api.longcat.chat/openai/v1').trim().replace(/\/+$/, '');
  if (baseUrl.endsWith('/chat/completions')) baseUrl = baseUrl.slice(0, -'/chat/completions'.length);
  return {
    apiKey: process.env.LONGCAT_API_KEY || process.env.LLM_API_KEY || '',
    baseUrl,
    model: process.env.LLM_MODEL || 'LongCat-2.5',
    thinking: process.env.LLM_THINKING || 'enabled'
  };
}

function isConfigured() {
  return Boolean(getConfig().apiKey);
}

async function chat({ messages, tools, toolChoice = 'auto', maxTokens = 1800, timeoutMs = 90000, thinking }) {
  const cfg = getConfig();
  if (!cfg.apiKey) throw new Error('未配置大模型 Key（LONGCAT_API_KEY）');

  const body = {
    model: cfg.model,
    messages,
    max_tokens: maxTokens
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = toolChoice;
  }
  const th = thinking || cfg.thinking;
  if (th === 'enabled' || th === 'disabled') body.thinking = { type: th };

  const started = Date.now();
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error || !Array.isArray(data.choices) || !data.choices.length) {
    const msg = (data && data.error && (data.error.message || data.error.type)) || (data && data.message) || `HTTP ${res.status}`;
    const err = new Error(`大模型调用失败：${msg}`);
    err.statusCode = res.status === 401 || res.status === 403 ? 502 : 502;
    throw err;
  }

  const choice = data.choices[0];
  return {
    message: choice.message || {},
    finishReason: choice.finish_reason,
    usage: data.usage || null,
    ms: Date.now() - started
  };
}

module.exports = { isConfigured, chat };
