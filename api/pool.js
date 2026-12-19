// Vercel Serverless Function: /api/pool
// 免费号池网关：把小站请求转发到 dsh-our-free-model（经 new-api），密钥留在服务端。
//
// 链路：浏览器 -> /api/pool(本函数) -> POOL_BASE_URL/v1/* -> 号池公网入口 -> 本机 new-api -> 免费模型
//
// 环境变量（在 Vercel 项目设置里配置，切勿写进前端）：
//   POOL_BASE_URL   必填。号池公网入口，例：https://ofm-free-pool.app.workbuddy.host
//   POOL_SHARECODE  可选。WorkBuddy 分享链接校验码，例：V3SRXAX63B
//   POOL_APIKEY     可选但推荐。new-api 令牌，例：sk-xxxx
//   POOL_MODEL      可选。前端未指定 model 时的默认值，例：kilo-auto/free
//   POOL_PUBLIC     可选。"true" 表示不要求登录（默认要求记忆宝登录态）
//
// 用法：
//   POST /api/pool                       body: { model, messages, stream?, ... }
//   GET  /api/pool?models=1              返回模型列表
//   POST /api/pool?models=1              同上（方便统一用 POST 的前端）
//
// 说明：号池本体是有状态常驻服务（SQLite + 登录态 + 隧道），无法塞进 serverless。
//       本函数只是无状态网关；号池后端需另在一台常驻机器上运行 start.mjs。

import { identity } from "../memory-box/lib/auth.js";

const MAX_BODY = 4 * 1024 * 1024;
const MAX_TEXT = 256 * 1024;
const CONNECT_TIMEOUT = 12000;
const IDLE_TIMEOUT = 20000;
const TOTAL_MAX = 55000; // Vercel Hobby 函数上限 60s，留 5s 余量

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  throw e;
}

// 读取并校验配置（来自环境变量，非用户输入）
function config() {
  let base = (process.env.POOL_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!base) fail(503, "号池未配置：请在 Vercel 环境变量设置 POOL_BASE_URL。");
  let url;
  try { url = new URL(base); } catch { fail(503, "POOL_BASE_URL 不是有效地址。"); }
  if (url.protocol !== "https:" || url.username || url.password) {
    fail(503, "POOL_BASE_URL 必须是无凭据的 HTTPS 地址。");
  }
  return {
    base,
    sharecode: (process.env.POOL_SHARECODE || "").trim(),
    apikey: (process.env.POOL_APIKEY || "").trim(),
    defaultModel: (process.env.POOL_MODEL || "").trim(),
    isPublic: String(process.env.POOL_PUBLIC || "").trim() === "true",
  };
}

// 拼接带校验参数的上游地址。
// WorkBuddy 网关会覆盖 Authorization 头，所以 apikey 走 URL 查询参数（中继会还原成 Bearer）。
// 同时仍带上 Authorization 头，兼容直连 new-api / 自有服务器的场景。
function targetURL(cfg, path) {
  const u = new URL(cfg.base + path);
  if (cfg.sharecode) u.searchParams.set("sharecode", cfg.sharecode);
  if (cfg.apikey) u.searchParams.set("apikey", cfg.apikey);
  return u.href;
}

function authHeaders(cfg) {
  const h = { "Content-Type": "application/json" };
  if (cfg.apikey) h["Authorization"] = "Bearer " + cfg.apikey;
  return h;
}

async function authorize(req, cfg) {
  if (cfg.isPublic) return;
  const user = await identity(req).catch(() => null);
  if (!user) fail(401, "请先用记忆宝账号登录后再使用号池。");
}

function readBody(req) {
  let body = req.body;
  try {
    const raw = Buffer.isBuffer(body) ? body.toString("utf8") : typeof body === "string" ? body : JSON.stringify(body);
    if (!raw) fail(400, "请求体必须是 JSON。");
    if (Buffer.byteLength(raw) > MAX_BODY) fail(413, "请求体超过 4 MiB。");
    if (typeof body === "string" || Buffer.isBuffer(body)) body = JSON.parse(raw);
  } catch (error) {
    if (error.status) throw error;
    fail(400, "请求体不是有效 JSON。");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "请求体必须是对象。");
  return body;
}

// 只转发必要字段，避免把奇怪参数带到上游
function cleanMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 100) fail(400, "messages 需为 1-100 条。");
  let bytes = 0;
  const out = [];
  for (const m of messages) {
    if (!m || !["system", "user", "assistant", "tool"].includes(m.role)) fail(400, "消息 role 不合法。");
    const content = m.content;
    if (typeof content === "string") {
      bytes += Buffer.byteLength(content);
      out.push({ role: m.role, content });
    } else if (Array.isArray(content) && content.length <= 20) {
      const parts = [];
      for (const p of content) {
        if (p?.type === "text" && typeof p.text === "string") {
          bytes += Buffer.byteLength(p.text);
          parts.push({ type: "text", text: p.text });
        } else if (p?.type === "image_url" && typeof p.image_url?.url === "string") {
          const d = p.image_url.url;
          if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(d)) fail(400, "图片只支持 base64 data URL。");
          if (Buffer.byteLength(d) > 3 * 1024 * 1024) fail(413, "图片过大。");
          parts.push({ type: "image_url", image_url: { url: d } });
        } else fail(400, "消息仅支持文本与内嵌图片。");
      }
      out.push({ role: m.role, content: parts });
    } else fail(400, "消息 content 不合法。");
  }
  if (bytes > MAX_TEXT) fail(413, "文本总量超过 256 KiB。");
  return out;
}

function buildPayload(body, cfg) {
  const model = String(body.model || cfg.defaultModel || "").replace(/^models\//, "").slice(0, 200);
  if (!model) fail(400, "请指定 model，或由管理员配置 POOL_MODEL。");
  const messages = cleanMessages(body.messages);
  const payload = { model, messages, stream: body.stream === true };
  for (const k of ["temperature", "top_p", "max_tokens", "presence_penalty", "frequency_penalty", "stop", "tools", "tool_choice"]) {
    if (body[k] !== undefined) payload[k] = body[k];
  }
  return payload;
}

async function fetchUpstream(url, init, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal, redirect: "error" });
    clearTimeout(timer);
    return { r, ctrl };
  } catch (e) {
    clearTimeout(timer);
    fail(502, e.name === "AbortError"
      ? "连不上号池（12 秒无响应）——后端隧道可能没在线，请先在本机运行 start.mjs。"
      : "连不上号池：" + e.message);
  }
}

async function handleModels(req, res, cfg) {
  const { r } = await fetchUpstream(targetURL(cfg, "/v1/models"), {
    method: "GET", headers: authHeaders(cfg),
  }, CONNECT_TIMEOUT);
  const text = await r.text().catch(() => "");
  res.status(r.status);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Attempts", "1");
  return res.end(text || JSON.stringify({ data: [] }));
}

async function handleChat(req, res, cfg, body) {
  const payload = buildPayload(body, cfg);
  const deadline = Date.now() + TOTAL_MAX;
  const { r, ctrl } = await fetchUpstream(targetURL(cfg, "/v1/chat/completions"), {
    method: "POST", headers: authHeaders(cfg), body: JSON.stringify(payload),
  }, CONNECT_TIMEOUT);

  if (!r.ok || !r.body) {
    const text = await r.text().catch(() => "");
    let msg = text.slice(0, 500);
    try { const j = JSON.parse(text); msg = j?.error?.message || j?.message || msg; } catch {}
    res.status(r.status);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.end(JSON.stringify({ error: { message: msg || `号池返回 ${r.status}` } }));
  }

  if (!payload.stream) {
    const text = await r.text();
    res.status(200);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Attempts", "1");
    return res.end(text);
  }

  // SSE 流式透传
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Attempts", "1");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 5000);
  const reader = r.body.getReader();
  try {
    while (true) {
      if (Date.now() > deadline) break;
      const idle = setTimeout(() => ctrl.abort(), IDLE_TIMEOUT);
      let chunk;
      try { chunk = await reader.read(); } finally { clearTimeout(idle); }
      if (chunk.done) break;
      res.write(Buffer.from(chunk.value));
    }
  } catch (e) {
    // 流被中断：尝试给前端一个可读的收尾
    try { res.write("data: " + JSON.stringify({ error: { message: "号池流中断：" + (e.message || "未知") } }) + "\n\n"); } catch {}
  } finally {
    clearInterval(ping);
    try { res.end(); } catch {}
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    const cfg = config();
    await authorize(req, cfg);

    const url = new URL(req.url || "/", "http://localhost");
    const wantModels = url.searchParams.get("models") === "1" || req.query?.models === "1";

    if (wantModels) {
      if (req.method !== "GET" && req.method !== "POST") {
        res.setHeader("Allow", "GET, POST");
        return res.status(405).json({ error: "Method Not Allowed" });
      }
      return await handleModels(req, res, cfg);
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method Not Allowed" });
    }

    const body = readBody(req);
    return await handleChat(req, res, cfg, body);
  } catch (error) {
    const status = error.status || 500;
    if (!res.headersSent) {
      res.status(status).json({ error: error.status ? error.message : "号池网关内部错误。" });
    } else {
      try { res.end(); } catch {}
    }
  }
}
