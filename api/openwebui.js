// /openwebui 的旧入口兼容 + 配置探测
// - 普通访问：有独立 Open WebUI 就 302 过去，没有就交给站内对话页 /ai.html
// - ?json=1（或 Accept: application/json）：只返回 { url }，给 /ai.html 判断要不要整页跳转
// 放在同一个函数里，是为了不额外占用 Vercel Hobby 的函数名额。
function resolveTarget(req) {
  try {
    const url = new URL((process.env.OPENWEBUI_PUBLIC_URL || "https://bookish-spoon-75wxwq6v6ggcrjjp-8080.app.github.dev").trim());
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    const siteHost = (req.headers?.host || "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
        /^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]*$/.test(hostname) &&
        !/\.(localhost|local|internal|test|invalid|example)$/.test(hostname) && hostname !== siteHost) {
      return url.href;
    }
  } catch {
    // 缺配置或配置无效：不跳转到占位地址
  }
  return "";
}

export default function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).end();
  }

  const wantsJson = /[?&]json=1(?:&|$)/.test(req.url || "") ||
    String(req.headers?.accept || "").includes("application/json");
  const target = resolveTarget(req);

  if (wantsJson) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(200).end(JSON.stringify({ url: target }));
  }

  // 有独立实例就整页交给它（登录、Cookie、WebSocket 都由它自己管）
  res.setHeader("Location", target || "/ai.html");
  return res.status(302).end();
}
