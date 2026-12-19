/* ============================================================
   小站 + 镇中记忆宝 本地预览
   - npm run dev       → 连真实 Supabase（需 .env 或环境变量）
   - npm run dev:fake  → 内存假数据库，数据重启即清空

   访问：
     http://127.0.0.1:8788/          小站首页
     http://127.0.0.1:8788/memory/   镇中记忆宝
   ============================================================ */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../.."); // 小站根目录
const PORT = Number(process.env.PORT || 8788);
const FAKE = process.env.MB_FAKE === "1" || process.argv.includes("--fake");
const PREFIX = "/api/mb";

if (FAKE) {
  process.env.SUPABASE_URL ||= "http://fake.supabase.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= "fake-service-key";
  process.env.MB_SECRET_KEY ||= "local-dev-secret-key";
  // 没有真实 Storage 时，直传地址指向本机
  process.env.MB_DIRECT_LOCAL ||= "1";
  const { installFakeSupabase } = await import("../tests/fake-supabase.mjs");
  installFakeSupabase();
  console.log("· 使用内存假数据库（重启即清空）");
}

const { default: handler } = await import("../api/[...route].js");
const { serveSiteFile } = await import("../api/[...route].js");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm"
};

async function serveStatic(req, res, pathname) {
  let relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  if (relative.endsWith("/")) relative += "index.html";
  const file = path.join(ROOT, relative);
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  try {
    const info = await stat(file);
    if (info.isDirectory()) return serveStatic(req, res, pathname.replace(/\/?$/, "/"));
    const buffer = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Content-Length": buffer.length,
      "Cache-Control": pathname.startsWith("/memory/assets/") ? "public, max-age=3600" : "no-cache"
    });
    res.end(buffer);
  } catch (_) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);

  // /site/<令牌>/<路径>：线上由 vercel.json 重写到 /api/rawsite/:path*，
  // 本地直接调同一个函数，保证验的就是线上那段代码
  if (url.pathname.startsWith("/site/")) {
    const rest = url.pathname.slice("/site/".length);
    const cut = rest.indexOf("/");
    const token = cut < 0 ? rest : rest.slice(0, cut);
    const target = cut < 0 ? "" : decodeURIComponent(rest.slice(cut + 1));
    try {
      await serveSiteFile(req, res, { token: decodeURIComponent(token), p: target });
    } catch (error) {
      console.error(error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" }).end('{"error":"服务器内部错误"}');
      }
    }
    return;
  }

  // /api/mb/* → 记忆宝；其余 /api/* 属于小站自己的函数，本地预览不模拟
  if (url.pathname === PREFIX || url.pathname.startsWith(PREFIX + "/")) {
    req.query = { route: url.pathname.slice(PREFIX.length).replace(/^\/+/, "").split("/").filter(Boolean) };
    try {
      await handler(req, res);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" }).end('{"error":"服务器内部错误"}');
      }
    }
    return;
  }

  const relative = url.pathname.replace(/^\/+/, "");
  if (relative.startsWith("memory/")) return serveStatic(req, res, url.pathname);
  if (url.pathname === "/") return serveStatic(req, res, "/index.html");
  if (/\.(html|css|js|mjs|png|jpg|svg|ico|woff2?|json)$/i.test(url.pathname)) {
    return serveStatic(req, res, url.pathname);
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`· 小站        → http://127.0.0.1:${PORT}/`);
  console.log(`· 镇中记忆宝  → http://127.0.0.1:${PORT}/memory/`);
  if (FAKE) console.log("· 管理员：admin / zzhdzj");
});
