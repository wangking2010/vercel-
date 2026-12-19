// Vercel Serverless Function: /api/sb/** —— Supabase 反向代理
//
// 为什么需要它：
//   Supabase 的域名（*.supabase.co）在国内经常连不上 / 握手失败。
//   把请求先打到本站的 Vercel 云函数，由境外机房的 Vercel 去连 Supabase，
//   浏览器就只需要访问本站域名，不用任何梯子。
//
// 用法：前端把  https://xxx.supabase.co/rest/v1/notes?select=*
//   换成  /api/sb/rest/v1/notes?select=*
//   并带上 x-sb-base（Supabase 项目地址）与 x-sb-key（anon key）
// 这两个值本来就是公开信息，真正的权限由数据库 RLS 策略控制。

const MAX_BODY = 4.5 * 1024 * 1024; // Vercel 云函数请求体上限

// 只允许转发到 Supabase 官方域名，避免变成任意网站的公网代理
const HOST_RE = /^[a-z0-9-]+\.supabase\.(co|in)$/i;

function normalizeBase(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:" || !HOST_RE.test(u.hostname)) return null;
    return u.origin;
  } catch (_) {
    return null;
  }
}

function resolveKey(req) {
  return String(req.headers["x-sb-key"] || process.env.SB_ANON_KEY || "").trim();
}

// 把原始请求体读成 Buffer（二进制安全，上传文件也走这条路）
async function readRaw(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("文件太大，超过 4.5MB（Vercel 免费版请求体上限）");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 只转发这些头，别的一概丢弃（host / connection / content-length 由 fetch 重算）
const PASS_HEADERS = [
  "authorization",
  "prefer",
  "accept",
  "content-type",
  "range",
  "x-client-info",
  "x-upsert",
  "cache-control"
];

export default async function handler(req, res) {
  const baseRaw = String(req.headers["x-sb-base"] || process.env.SB_URL || "").trim();
  const key = resolveKey(req);

  if (!baseRaw || !key) {
    res.status(400).json({
      error: "缺少 Supabase 地址或 key（请求头 x-sb-base / x-sb-key）"
    });
    return;
  }

  const base = normalizeBase(baseRaw);
  if (!base) {
    res.status(400).json({ error: "Supabase 地址不合法（只允许 https://*.supabase.co）" });
    return;
  }

  // 用 req.url 而不是 req.query.path，能原样保留复杂的查询串
  let tail = String(req.url || "").replace(/^\/api\/sb/, "");
  if (!tail.startsWith("/")) tail = "/" + tail;

  const target = base + tail;
  const method = (req.method || "GET").toUpperCase();

  const headers = { apikey: key };
  for (const h of PASS_HEADERS) {
    const v = req.headers[h];
    if (v !== undefined && v !== "") headers[h] = Array.isArray(v) ? v.join(", ") : String(v);
  }
  // 没带 Authorization 时用 anon key 兜底（匿名读公开表要用）
  if (!headers.authorization) headers.authorization = "Bearer " + key;

  let body;
  if (method !== "GET" && method !== "HEAD") {
    try {
      body = await readRaw(req);
    } catch (e) {
      res.status(413).json({ error: e.message });
      return;
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55000);

  try {
    const r = await fetch(target, {
      method,
      headers,
      body: body && body.length ? body : undefined,
      signal: ctrl.signal,
      redirect: "manual"
    });

    const buf = Buffer.from(await r.arrayBuffer());

    res.statusCode = r.status;
    // 标记：让前端知道「确实经过了代理」，而不是拿到 Vercel 的 404 页面
    res.setHeader("x-sb-proxy", "1");
    res.setHeader("access-control-allow-origin", "*");
    for (const h of ["content-type", "content-range", "x-total-count", "location", "cache-control"]) {
      const v = r.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    // 让浏览器和中间层都别缓存 API 结果
    res.setHeader("cache-control", "no-store");
    res.end(buf);
  } catch (e) {
    const msg = e.name === "AbortError" ? "请求 Supabase 超时（55 秒）" : ("转发失败：" + e.message);
    res.status(502).json({ error: msg });
  } finally {
    clearTimeout(timer);
  }
}
