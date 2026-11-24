// Use a normal navigation so Open WebUI owns its login, cookies and WebSocket origin.
export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).end();
  }

  let target;
  try {
    const url = new URL((process.env.OPENWEBUI_PUBLIC_URL || "").trim());
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    const siteHost = (req.headers?.host || "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
        /^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/.test(hostname) &&
        !/\.(localhost|local|internal|test|invalid|example)$/.test(hostname) && hostname !== siteHost) {
      target = url.href;
    }
  } catch {
    // Missing or invalid deployment configuration: do not redirect to a placeholder.
  }

  if (target) {
    res.setHeader("Location", target);
    return res.status(302).end();
  }

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(503).end(req.method === "HEAD" ? undefined : `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Open WebUI 尚未连接</title><main><h1>Open WebUI 尚未连接</h1>
<p>小站还没有配置可用的 Open WebUI 公网地址。</p>
<p><a href="/">返回首页</a></p></main></html>`);
}
