import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { identity } from "../../memory-box/lib/auth.js";

const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
// GitHub Models：免费额度（约 15 次/分、150 次/天），OpenAI 协议，Key 用带 models:read 的 PAT
const GITHUB_BASE = "https://models.github.ai/inference";
const MAX_BODY = 4 * 1024 * 1024;
const MAX_TEXT = 128 * 1024;
const MAX_IMAGES = 3 * 1024 * 1024;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

/** 只认记忆宝登录态：不再有站点口令这一层。 */
async function authorize(req) {
  const user = await identity(req).catch(() => null);
  if (user) return user;
  fail(401, "请先用记忆宝账号登录后再使用 AI。");
}

function readBody(req) {
  const length = req.headers?.["content-length"];
  if (length && (!/^\d+$/.test(String(length)) || Number(length) > MAX_BODY)) fail(413, "请求体超过 4 MiB 限制。");
  let body = req.body;
  try {
    const raw = Buffer.isBuffer(body) ? body.toString("utf8") : typeof body === "string" ? body : JSON.stringify(body);
    if (!raw) fail(400, "请求体必须是 JSON 对象。");
    if (Buffer.byteLength(raw) > MAX_BODY) fail(413, "请求体超过 4 MiB 限制。");
    if (typeof body === "string" || Buffer.isBuffer(body)) body = JSON.parse(raw);
  } catch (error) {
    if (error.status) throw error;
    fail(400, "请求体不是有效 JSON。");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "请求体必须是 JSON 对象。");
  return body;
}

function validateMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 100) fail(400, "messages 必须包含 1–100 条消息。");
  let textBytes = 0, imageBytes = 0, images = 0;
  for (const message of messages) {
    if (!message || !["system", "user", "assistant"].includes(message.role)) fail(400, "消息 role 不合法。");
    if (typeof message.content === "string") {
      textBytes += Buffer.byteLength(message.content);
    } else if (Array.isArray(message.content) && message.content.length && message.content.length <= 20) {
      for (const part of message.content) {
        if (part?.type === "text" && typeof part.text === "string") {
          textBytes += Buffer.byteLength(part.text);
        } else if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
          // 不让上游代为抓取任意图片网址；只接受有限大小的内嵌图片。
          const data = part.image_url.url;
          if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) fail(400, "图片只支持 PNG/JPEG/WebP/GIF 的 base64 data URL，不支持远程图片地址。");
          images++;
          imageBytes += Buffer.byteLength(data);
        } else fail(400, "消息仅支持文本和内嵌图片。");
      }
    } else fail(400, "消息 content 不合法。");
    if (textBytes > MAX_TEXT || imageBytes > MAX_IMAGES || images > 6) fail(413, "消息总量超限：文本最多 128 KiB，图片 base64 合计最多 3 MiB、6 张。");
  }
  // 只转发验证过的字段，避免额外字段绕过消息限制。
  return messages.map(({ role, content }) => ({ role, content: typeof content === "string" ? content : content.map(part =>
    part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: part.image_url.url } }) }));
}

function publicIP(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  // 只允许全球单播 IPv6；排除映射 IPv4、NAT64、ULA、链路本地及特殊用途段。
  if (version === 6) {
    const [first, second = "0"] = address.toLowerCase().split(":");
    const a = parseInt(first, 16), b = parseInt(second || "0", 16);
    return a >= 0x2000 && a <= 0x3fff && !(a === 0x2001 && (b <= 0x1ff || b === 0xdb8)) && a !== 0x2002 && a !== 0x3fff;
  }
  return false;
}

function parseURL(value, status = 400) {
  let url;
  try { url = new URL(value); } catch (_) { fail(status, "AI 接口地址不是有效 URL。"); }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") ||
      (isIP(host) && !publicIP(host))) {
    fail(status, "AI 接口仅允许无凭据、无查询参数的 HTTPS 公网地址，禁止内网或 loopback。");
  }
  return url;
}

async function validateDestination(url) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return;
  let addresses;
  try { addresses = await lookup(host, { all: true, verbatim: true }); }
  catch (_) { fail(400, "无法解析 AI 接口域名。"); }
  if (!addresses.length || addresses.some(({ address }) => !publicIP(address))) fail(400, "AI 接口域名解析到内网或非公网地址，已拒绝。");
}

export async function aiFetch(input, init = {}) {
  const url = parseURL(input);
  await validateDestination(url);
  // 每次请求（包括 models、probe 和重试）都校验；绝不携带 Key 跟随重定向。
  // DNS 检查与 fetch 自身解析之间仍有重绑定窗口，部署侧应同时限制出站私网流量。
  return fetch(url.href, { ...init, redirect: "error" });
}

export async function prepareAccess(req, res, { chat = false, resolveShared } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return null;
  }
  try {
    const user = await authorize(req);
    const body = readBody(req);
    if (resolveShared) {
      const messages = validateMessages(body.messages);
      const shared = await resolveShared(user, body.source, body.model);
      return { ...shared, user, channel: body.source, messages, fast: false, provider: "" };
    }
    const cfg = body.config === undefined ? {} : body.config;
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) fail(400, "config 必须是对象。");
    for (const [field, max] of [["api_key", 4096], ["base_url", 2048], ["model", 200], ["provider", 32]]) {
      if (cfg[field] !== undefined && (typeof cfg[field] !== "string" || cfg[field].length > max)) fail(400, `config.${field} 格式或长度不合法。`);
    }
    const ownKey = (cfg.api_key || "").trim();
    // 只认白名单里的 provider，其余一律回落到默认接口，防止前端随手写个名字就换掉上游。
    const provider = (cfg.provider || "").trim().toLowerCase() === "github" ? "github" : "";
    const trusted = parseURL(provider === "github"
      ? (process.env.AI_BASE_URL_GITHUB || GITHUB_BASE)
      : (process.env.AI_BASE_URL || DEFAULT_BASE), 503).href.replace(/\/+$/, "");
    const base = cfg.base_url ? parseURL(cfg.base_url).href.replace(/\/+$/, "") : trusted;
    if (!ownKey && base !== trusted) fail(403, "自定义 base_url 必须提供自己的 API Key；服务器 Key 仅允许用于服务器配置的可信接口。");
    const apiKey = ownKey || (provider === "github" ? process.env.AI_API_KEY_GITHUB : process.env.AI_API_KEY);
    if (!apiKey) fail(503, provider === "github"
      ? "GitHub Models 还没有 Key：① 在 Vercel 环境变量里加 AI_API_KEY_GITHUB（GitHub PAT，勾 models:read）后重新部署；② 或直接把这个 PAT 存到「个人界面」的 AI 密钥里，不用重新部署。"
      : "未配置可用 API Key：请填写自己的 Key，或由管理员配置 AI_API_KEY 后重新部署。");
    const messages = chat ? validateMessages(body.messages) : undefined;
    await validateDestination(parseURL(base));
    return { user, channel: ownKey ? 'personal' : provider || 'default', apiKey, baseURL: base, provider, requested: (cfg.model || (provider === "github" ? "" : process.env.AI_MODEL) || "").replace(/^models\//, ""), fast: cfg.fast !== false, messages };
  } catch (error) {
    const status = error.detail ? 500 : (error.status || 500);
    res.status(status).json({ ok: false, error: status < 500 ? error.message : "AI 配置服务暂时不可用。" });
    return null;
  }
}
