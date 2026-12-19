// Vercel Serverless Function: POST /api/check
// 配置体检：验证 API Key / 接口地址 / 模型名，返回可用模型列表
// 请求体: { config: { api_key, base_url, model } }；所有请求均需记忆宝登录态。

import { prepareAccess, aiFetch } from "./access.js";
const BAD_WORDS = /image|audio|video|embedding|tts|live|thinking|aqa|learnlm|gemma/i;
const MAX_TRIES = 4; // 每试一个模型都算一次额度，别贪多

export default async function handler(req, res) {
  const access = await prepareAccess(req, res);
  if (!access) return;
  const { apiKey: API_KEY, baseURL: BASE_URL, requested, fast } = access;

  // 1) 拉取模型列表（不一定所有服务商都支持，失败不致命）
  let models = [];
  try {
    const r = await aiFetch(`${BASE_URL}/models`, {
      headers: { "Authorization": `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(8000)
    });
    if (r.ok) {
      const j = await r.json();
      models = (j.data || []).map(m => (m.id || "").replace(/^models\//, "")).filter(Boolean);
    }
  } catch (_) {}

  // 2) 构建候选队列：用户指定 > 别名 > 列表里的 Flash > 兜底
  const tried = new Set();
  const queue = [];
  const push = (m) => { if (m && !tried.has(m)) { tried.add(m); queue.push(m); } };
  push(requested);
  push("gemini-flash-latest");
  const flashIds = models
    .filter(id => /flash/i.test(id) && !BAD_WORDS.test(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  // 稳定正式版优先，preview / omni 等实验模型垫底（免费额度极小）
  const stableIds = flashIds.filter(id => !/preview|exp\b|omni/i.test(id));
  const experimental = flashIds.filter(id => /preview|exp\b|omni/i.test(id));
  [...stableIds, ...experimental].forEach(push);
  push("gemini-2.5-flash");

  // 3) 逐个试发一条最小请求（非流式，max_tokens 很小，几乎不耗额度）
  let lastErr = "";
  for (let i = 0; i < Math.min(queue.length, MAX_TRIES); i++) {
    const model = queue[i];
    try {
      const effort = reasoningEffortFor(model, fast);
      let r = await probe(BASE_URL, API_KEY, model, effort);
      if (!r.ok && effort && (r.status === 400 || r.status === 422)) {
        await r.text().catch(() => "");
        r = await probe(BASE_URL, API_KEY, model, null); // 不认识 reasoning_effort 就去掉
      }
      if (r.ok) {
        const j = await r.json().catch(() => null);
        const reply = j?.choices?.[0]?.message?.content || "";
        return res.status(200).json({
          ok: true,
          model,
          reply: reply.slice(0, 100),
          base_url: BASE_URL,
          models: models.slice(0, 60)
        });
      }
      const t = await r.text().catch(() => "");
      if (r.status === 401 || r.status === 403) {
        return res.status(200).json({ ok: false, error: `API Key 被拒绝(${r.status})，Key 可能填错了：${t.slice(0, 300)}` });
      }
      lastErr = `${model} -> ${r.status}: ${t.slice(0, 160)}`;
    } catch (e) {
      lastErr = `${model} -> 网络错误: ${e.message}`;
    }
  }

  return res.status(200).json({
    ok: false,
    error: "接口能连上，但试遍了候选模型都失败。最后错误: " + lastErr,
    models: models.slice(0, 60)
  });
}

function reasoningEffortFor(model, fast) {
  if (!fast) return null;
  const m = String(model || "").toLowerCase();
  if (!/gemini/.test(m)) return null;
  if (/pro/.test(m)) return null;
  if (/2[.\-]5/.test(m)) return "none";
  if (/flash[-_]?lite/.test(m)) return "none";
  return "low";
}

function probe(BASE_URL, API_KEY, model, effort) {
  const body = {
    model,
    messages: [{ role: "user", content: "回复\"OK\"" }],
    max_tokens: 200,
    stream: false
  };
  if (effort) body.reasoning_effort = effort;
  const signal = (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
    ? AbortSignal.timeout(10000)
    : undefined;
  return aiFetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${API_KEY}`
    },
    body: JSON.stringify(body),
    signal
  });
}
