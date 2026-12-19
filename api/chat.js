// Vercel Serverless Function: POST /api/chat
// 流式转发到受保护的 OpenAI 兼容接口（所有请求均需记忆宝登录态）
//
// 自带 Key 可选公网接口；服务器 Key 仅可访问服务器配置的可信接口。
//   网页配置（body.config）: { api_key, base_url, model, fast }
//   环境变量: AI_API_KEY / AI_BASE_URL / AI_MODEL
//
// 省额度原则（免费 Key 每天次数有限，一次提问只该消耗 1 次）：
//   1. 明确了模型就只试它，失败才兜底，绝不无脑遍历
//   2. 遇到 429（额度/频率超限）立刻停手，不拿别的模型额度去撞
//   3. 某个模型曾拒绝 reasoning_effort，就记住它，不再重复发一遍
//   4. 响应头 X-Attempts 告诉前端「这次到底发了几次上游请求」

import { prepareAccess, aiFetch } from "./_lib/access.js";
import { identity } from "../memory-box/lib/auth.js";
import { getSecret } from "../memory-box/lib/secrets.js";
import { select } from "../memory-box/lib/supa.js";
import { handleTts } from "../lib/tts.js";
import { sharedCatalog, sharedModel } from "./_lib/shared-models.js";

/**
 * 用户在「个人界面」保存的 AI 密钥 / 模型：服务端注入，密钥永不出服务器。
 * 前端自己带的 config 仍然优先；只有没填 api_key 时才用用户保存的。
 */
async function injectSavedKey(req) {
  try {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
    if (!body) return;
    body.config = body.config && typeof body.config === "object" && !Array.isArray(body.config) ? body.config : {};
    // provider=github 时不能用用户存的 Gemini Key：只认 GitHub 令牌，且不改 base_url
    if (body.config.api_key) return;
    const wantsGithub = body.config.provider === "github";
    const id = await identity(req);
    if (!id) return;
    const saved = await getSecret(id.name);
    if (!saved) return;
    if (wantsGithub) {
      // 没在 Vercel 配 AI_API_KEY_GITHUB 时，用个人界面里存的 PAT 顶上，省一次重新部署
      if (/^(ghp_|github_pat_)/.test(String(saved.secret || "").trim())) {
        body.config.api_key = String(saved.secret).trim();
      }
      return;
    }
    body.config.api_key = saved.secret;
    if (!body.config.base_url && /^https?:\/\//.test(saved.provider || "")) {
      body.config.base_url = saved.provider;
    }
    if (!body.config.model) {
      const rows = await select("mb_prefs", `name=eq.${encodeURIComponent(id.name)}&k=eq.ai&select=v`);
      const model = rows?.[0]?.v?.model;
      if (model) body.config.model = String(model).slice(0, 200);
    }
  } catch (_) {
    // 注入失败就走原来的逻辑（登录态校验 / 前端自带配置）
  }
}

// 超时保护（Vercel 免费版函数最长跑 60 秒，超时会被强杀成 FUNCTION_INVOCATION_TIMEOUT）
const CONNECT_TIMEOUT = 12000;  // 连接上游最多等 12 秒
const IDLE_TIMEOUT   = 20000;   // 流连续 20 秒没有新数据就断开
const TOTAL_MAX      = 55000;   // 单次回答总时长上限 55 秒，给自身留 5 秒余量

const cached = {};            // base_url -> 已验证可用的模型
const noEffort = new Set();   // 拒绝过 reasoning_effort 的模型

const BAD_WORDS = /image|audio|video|embedding|tts|live|thinking|aqa|learnlm|gemma/i;
const GEMINI_FALLBACKS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite"];
// GitHub Models 的模型 ID 必须带厂商前缀，裸名会直接校验失败
const GITHUB_FALLBACKS = ["openai/gpt-4.1-mini", "openai/gpt-4o-mini", "openai/o4-mini"];

function fallbacksFor(provider) {
  return provider === "github" ? GITHUB_FALLBACKS : GEMINI_FALLBACKS;
}

function defaultModelFor(provider) {
  return provider === "github" ? "openai/gpt-4o-mini" : "gemini-flash-latest";
}

function quotaMessage(provider) {
  if (provider === "github") {
    return "GitHub Models 免费额度用完了（429）：大约 15 次/分钟、150 次/天，按小时和按天分别计算。\n\n① 刚发太快 → 等 1 分钟重试；② 今天的次数用尽 → 明天自动重置。想把额度留给正事，可以去 GitHub 设置里把这个 PAT 的权限收紧，或换一个账号的 PAT。";
  }
  return "免费额度或频率到上限了（429）。① 只是刚才发太快 → 等 1 分钟再试；② 今天这个模型的次数用完了 → 明天自动重置，不用付费。可在 ⚙ 设置里换一个模型名（每个模型额度独立计算）。";
}

// 根据模型名决定思考强度
function reasoningEffortFor(model, fast) {
  if (!fast) return null;
  const m = String(model || "").toLowerCase();
  if (!/gemini/.test(m)) return null;      // 其他服务商不传，免得报错
  if (/pro/.test(m)) return null;          // 2.5 Pro 关不掉
  if (noEffort.has(model)) return null;    // 之前被拒过
  if (/2[.\-]5/.test(m)) return "none";
  if (/flash[-_]?lite/.test(m)) return "none";
  return "low";
}

export default async function handler(req, res) {
  // /api/tts 通过 vercel.json 重写到这里（Hobby 计划函数数量已满，无法单独建函数）
  if (/[?&]tts=1(&|$)/.test(req.url || "")) return handleTts(req, res);

  const mode = new URL(req.url || "/", "https://local.invalid").searchParams;
  if (mode.get("catalog") === "1") return sharedCatalog(req, res);
  if (mode.get("shared") === "1") {
    const access = await prepareAccess(req, res, { chat: true, resolveShared: sharedModel });
    if (!access) return;
    const { requested, apiKey, baseURL, messages } = access;
    const result = await tryStream(requested, apiKey, baseURL, messages, res, false, Date.now() + TOTAL_MAX);
    if (!result.ok) res.status(result.status === 429 ? 429 : 502).json({ error: result.status === 429 ? "该模型已达到额度或频率上限。" : "所选模型无法完成对话，请切换模型或联系管理员。" });
    return;
  }
  await injectSavedKey(req);
  const access = await prepareAccess(req, res, { chat: true });
  if (!access) return;
  const { apiKey: API_KEY, baseURL: BASE_URL, requested, fast, messages, provider } = access;

  // 主模型：用户明确指定 > 上次验证可用 > 该来源的默认模型
  const primary = requested || cached[BASE_URL] || defaultModelFor(provider);
  const deadline = Date.now() + TOTAL_MAX;   // 所有尝试共享这 55 秒预算
  let attempts = 0;
  let lastErr = "";

  attempts++;
  res.setHeader("X-Attempts", String(attempts));
  let r = await tryStream(primary, API_KEY, BASE_URL, messages, res, fast, deadline);
  if (r.ok) { cached[BASE_URL] = primary; return; }
  if (r.fatal) { res.status(r.status).json({ error: r.err, attempts }); return; }
  if (r.status === 429) { res.status(429).json({ error: quotaMessage(provider), attempts }); return; } // 不烧别的模型额度
  lastErr = r.err;

  // 兜底：主模型不存在/不可用时才换，最多 3 个
  const queue = [];
  for (const m of [cached[BASE_URL], ...fallbacksFor(provider)]) {
    const id = (m || "").replace(/^models\//, "");
    if (id && id !== primary && !queue.includes(id)) queue.push(id);
  }

  for (const model of queue.slice(0, 3)) {
    if (Date.now() > deadline - 8000) break;   // 余量不够，别再拿额度去撞
    attempts++;
    res.setHeader("X-Attempts", String(attempts));
    r = await tryStream(model, API_KEY, BASE_URL, messages, res, fast, deadline);
    if (r.ok) { cached[BASE_URL] = model; return; }
    if (r.fatal) { res.status(r.status).json({ error: r.err, attempts }); return; }
    if (r.status === 429) { res.status(429).json({ error: quotaMessage(provider), attempts }); return; }
    lastErr = r.err;
  }

  // 最后：查一次模型列表，挑稳定版 Flash，再试一次（时间不够就跳过）
  if (provider !== "github" && Date.now() < deadline - 12000) {
    const discovered = await discoverFlashModel(API_KEY, BASE_URL);
    if (discovered && discovered !== primary && !queue.includes(discovered)) {
      attempts++;
      res.setHeader("X-Attempts", String(attempts));
      r = await tryStream(discovered, API_KEY, BASE_URL, messages, res, fast, deadline);
      if (r.ok) { cached[BASE_URL] = discovered; return; }
      lastErr = r.err;
    }
  }

  res.status(502).json({ error: "没有找到可用的模型。最后错误: " + (lastErr || "未知"), attempts });
}

async function rawPost(model, API_KEY, BASE_URL, messages, fast, withEffort, deadline) {
  const payload = { model, messages, stream: true };
  const effort = withEffort ? reasoningEffortFor(model, fast) : null;
  if (effort) payload.reasoning_effort = effort;

  const budget = Math.max(3000, Math.min(CONNECT_TIMEOUT, deadline - Date.now()));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budget);
  try {
    const upstream = await aiFetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${API_KEY}`
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    return { upstream, usedEffort: !!effort, ctrl };
  } catch (e) {
    clearTimeout(timer);
    throw new Error(e.name === "AbortError" ? "连不上上游接口（12 秒无响应），可能是地址写错或被网络拦截" : e.message);
  }
}

async function tryStream(model, API_KEY, BASE_URL, messages, res, fast, deadline) {
  let upstream, ctrl, text = "";

  try {
    const first = await rawPost(model, API_KEY, BASE_URL, messages, fast, true, deadline);
    upstream = first.upstream;
    ctrl = first.ctrl;

    // 该模型不接受 reasoning_effort -> 记住它，去掉参数重发（每个实例只重发这一次）
    if (!upstream.ok && first.usedEffort && (upstream.status === 400 || upstream.status === 422)) {
      text = await upstream.text().catch(() => "");
      if (/reasoning|thinking|unknown|unsupported|invalid/i.test(text)) {
        noEffort.add(model);
        const retry = await rawPost(model, API_KEY, BASE_URL, messages, fast, false, deadline);
        upstream = retry.upstream;
        ctrl = retry.ctrl;
        text = "";
      }
    }
  } catch (e) {
    return { ok: false, err: "上游请求失败: " + e.message };
  }

  if (!upstream.ok || !upstream.body) {
    if (!text) text = await upstream.text().catch(() => "");
    if (upstream.status === 401 || upstream.status === 403) {
      return { ok: false, fatal: true, status: upstream.status, err: `API Key 被拒绝(${upstream.status})，请检查 Key 是否正确: ${text.slice(0, 300)}` };
    }
    return { ok: false, status: upstream.status, err: `模型 ${model}(${upstream.status}): ${text.slice(0, 200)}` };
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  // 直接把一句话当成回答推给前端（用于超时/空响应的兜底提示）
  const say = msg => {
    try {
      res.write("data: " + JSON.stringify({ choices: [{ delta: { content: msg } }] }) + "\n\n");
    } catch (_) {}
  };

  // 长时间无数据时发 SSE 注释心跳，防止代理/浏览器判定连接超时
  const ping = setInterval(() => {
    try { res.write(": ping\n\n"); } catch (_) {}
  }, 5000);

  const reader = upstream.body.getReader();
  let gotAny = false;
  let stoppedBy = "";   // timeout | idle | 空

  try {
    while (true) {
      if (Date.now() > deadline) { stoppedBy = "timeout"; break; }
      const idle = setTimeout(() => ctrl.abort(), IDLE_TIMEOUT);
      let chunk;
      try {
        chunk = await reader.read();
      } finally {
        clearTimeout(idle);
      }
      if (chunk.done) break;
      gotAny = true;
      res.write(Buffer.from(chunk.value));
    }
  } catch (_) {
    stoppedBy = Date.now() > deadline ? "timeout" : "idle";   // 超时或客户端提前断开
  }
  clearInterval(ping);

  if (stoppedBy === "timeout" || (stoppedBy === "idle" && gotAny)) {
    say("\n\n（这次回答拖到 55 秒上限，先显示到这里。回一句「继续」我就接着往下写。）");
  } else if (!gotAny) {
    say("（上游 20 秒没吐任何内容。多半是模型名不对或该模型临时拥堵——到右上角 ⚙ 设置换一个模型再试。若反复如此，把设置里的“接口地址”清空，用默认的 Google 官方地址。）");
  }
  res.end();
  return { ok: true };
}

async function listModels(API_KEY, BASE_URL) {
  try {
    const r = await aiFetch(`${BASE_URL}/models`, {
      headers: { "Authorization": `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.data || []).map(m => (m.id || "").replace(/^models\//, "")).filter(Boolean);
  } catch (_) {
    return [];
  }
}

async function discoverFlashModel(API_KEY, BASE_URL) {
  const ids = await listModels(API_KEY, BASE_URL);
  const good = ids
    .filter(id => /flash/i.test(id) && !BAD_WORDS.test(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  // 优先稳定正式版：preview / exp / omni 这类实验模型免费额度极小，别选
  const stable = good.filter(id => !/preview|exp\b|omni/i.test(id));
  return stable[0] || good[0] || null;
}
