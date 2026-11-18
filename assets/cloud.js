/* ============================================================
   云端客户端（Supabase 的轻量封装）
   - 只用 fetch，不依赖任何国外 CDN，国内也能跑
   - 密码在服务端用 bcrypt/scrypt 加密，网页源码里看不到
   - 会话（登录状态）存在 localStorage，刷新/关浏览器不丢
   ============================================================ */
window.Cloud = (function () {
  const CFG = window.CLOUD_CONFIG || {};
  const BASE = (CFG.url || "").replace(/\/+$/, "");
  const KEY = CFG.anonKey || "";
  const MAIL_DOMAIN = CFG.mailDomain || "users.qwwq.site";
  const SESS_KEY = "cloud_session_v1";
  const enabled = !!(BASE && KEY);

  let session = null;
  let profileCache = null;

  function loadSession() {
    try { session = JSON.parse(localStorage.getItem(SESS_KEY)) || null; } catch (_) { session = null; }
  }
  function saveSession() {
    try {
      if (session) localStorage.setItem(SESS_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESS_KEY);
    } catch (_) {}
  }
  loadSession();

  /* 用户名 → 内部邮箱（这样可以用 qwwq / 密码 登录，而不必记邮箱） */
  function toEmail(id) {
    const v = String(id || "").trim();
    return v.includes("@") ? v : v.toLowerCase() + "@" + MAIL_DOMAIN;
  }

  /* ---------- 传输通道：优先走本站云函数中转（免梯子），失败再直连 ---------- */
  const PROXY = "/api/sb";
  let transport = null;   // "proxy" | "direct"

  function proxyUsable() {
    if (typeof location === "undefined") return false;
    if (location.protocol === "file:") return false;
    const h = location.hostname;
    return h !== "localhost" && h !== "127.0.0.1" && h !== "0.0.0.0";
  }

  function buildRequest(path, opts, mode) {
    const headers = Object.assign(
      { "apikey": KEY, "Content-Type": "application/json" },
      opts.headers || {}
    );
    let url;
    if (mode === "proxy") {
      url = PROXY + path;
      headers["x-sb-base"] = BASE;
      headers["x-sb-key"] = KEY;
    } else {
      url = BASE + path;
    }
    return fetch(url, { method: opts.method || "GET", headers, body: opts.body });
  }

  async function raw(path, opts) {
    opts = opts || {};
    const modes = transport
      ? [transport].concat(transport === "proxy" ? ["direct"] : ["proxy"])
      : (proxyUsable() ? ["proxy", "direct"] : ["direct"]);

    let res = null, lastErr = null;
    for (const mode of modes) {
      try {
        const r = await buildRequest(path, opts, mode);
        // 代理没部署（本地预览 / 旧部署）会拿到 Vercel 的 404 页面，没有这个标记头
        if (mode === "proxy" && !r.headers.get("x-sb-proxy")) {
          lastErr = new Error("本站中转不可用");
          continue;
        }
        transport = mode;
        res = r;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!res) {
      const err = new Error("连不上云端（中转与直连都失败：" + (lastErr ? lastErr.message : "未知") + "）");
      err.status = 0;
      throw err;
    }

    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
    if (!res.ok) {
      const d = data || {};
      const msg = d.error_description || d.msg || d.message || d.error || ("HTTP " + res.status);
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function adopt(d) {
    if (!d || !d.access_token) return null;
    session = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: Date.now() + (d.expires_in || 3600) * 1000,
      user: d.user || (session && session.user) || null
    };
    saveSession();
    profileCache = null;
    return session;
  }

  /* 令牌快过期就自动续期 */
  async function fresh() {
    if (!session) return null;
    if (session.expires_at - 60000 > Date.now()) return session;
    try {
      const d = await raw("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      return adopt(d);
    } catch (_) {
      session = null; saveSession();
      return null;
    }
  }

  async function authHeader() {
    const s = await fresh();
    return "Bearer " + (s ? s.access_token : KEY);
  }

  async function rest(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ Authorization: await authHeader() }, opts.headers || {});
    return raw("/rest/v1/" + path, {
      method: opts.method || "GET",
      headers,
      body: opts.body
    });
  }

  /* ---------------- 账号 ---------------- */
  async function signUp(username, password) {
    if (!/^[a-zA-Z0-9_-]{2,20}$/.test(username))
      throw new Error("用户名只能用 2–20 位字母、数字、下划线");
    if (String(password).length < 6) throw new Error("密码至少 6 位");
    const d = await raw("/auth/v1/signup", {
      method: "POST",
      body: JSON.stringify({ email: toEmail(username), password, data: { username } })
    });
    if (!d || !d.access_token) {
      throw new Error("注册成功，但项目开启了邮箱验证。请在 Supabase 关闭 “Confirm email” 后再试。");
    }
    adopt(d);
    return d.user;
  }

  async function signIn(identifier, password) {
    const d = await raw("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: JSON.stringify({ email: toEmail(identifier), password })
    });
    adopt(d);
    return d.user;
  }

  async function signOut() {
    try {
      if (session) {
        await raw("/auth/v1/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + session.access_token }
        });
      }
    } catch (_) {}
    session = null; profileCache = null; saveSession();
  }

  function user() { return session ? session.user : null; }
  function userId() { const u = user(); return u ? u.id : null; }

  async function profile() {
    if (!userId()) return null;
    if (profileCache) return profileCache;
    const rows = await rest("profiles?select=username,role&id=eq." + userId());
    profileCache = (rows && rows[0]) || null;
    return profileCache;
  }
  async function isAdmin() {
    const p = await profile().catch(() => null);
    return !!(p && p.role === "admin");
  }

  /* ---------------- 首页文字 ---------------- */
  async function siteText() {
    const rows = await rest("site_text?select=data&id=eq.1");
    return (rows && rows[0] && rows[0].data) || {};
  }
  async function saveSiteText(data) {
    return rest("site_text?id=eq.1", {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ data, updated_at: new Date().toISOString() })
    });
  }

  /* ---------------- 笔记 ---------------- */
  async function notesList(limit) {
    return rest("notes?select=id,title,content,author,created_at&order=created_at.desc&limit=" + (limit || 100));
  }
  async function noteAdd(title, content) {
    if (!userId()) throw new Error("请先登录再保存笔记");
    const p = await profile().catch(() => null);
    return rest("notes", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: userId(),
        author: p ? p.username : null,
        title: title,
        content: content
      })
    });
  }
  async function noteDel(id) {
    return rest("notes?id=eq." + id, { method: "DELETE" });
  }

  /* ---------------- AI 对话记录 ---------------- */
  async function chatsList() {
    if (!userId()) return [];
    return rest("chats?select=id,title,messages,updated_at&order=updated_at.desc&limit=60");
  }
  async function chatSave(remoteId, title, messages) {
    if (!userId()) return null;
    const body = { title: title, messages: messages, updated_at: new Date().toISOString() };
    if (remoteId) {
      await rest("chats?id=eq." + remoteId, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(body)
      });
      return remoteId;
    }
    const rows = await rest("chats", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(Object.assign({ user_id: userId() }, body))
    });
    return rows && rows[0] ? rows[0].id : null;
  }
  async function chatDel(remoteId) {
    if (!remoteId || !userId()) return;
    return rest("chats?id=eq." + remoteId, { method: "DELETE" });
  }

  /* ---------------- 留言板 ---------------- */
  async function msgList(limit) {
    return rest("messages?select=id,name,content,created_at,user_id&order=created_at.desc&limit=" + (limit || 50));
  }
  async function msgAdd(content) {
    if (!userId()) throw new Error("登录后才能留言（防止机器人刷屏）");
    const p = await profile().catch(() => null);
    return rest("messages", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: userId(),
        name: p ? p.username : "访客",
        content: content
      })
    });
  }
  async function msgDel(id) {
    return rest("messages?id=eq." + id, { method: "DELETE" });
  }

  /* ---------------- 文件柜（Supabase Storage） ---------------- */
  const BUCKET = "files";

  function encPath(path) {
    return String(path).split("/").map(encodeURIComponent).join("/");
  }
  function myFolder() {
    const id = userId();
    if (!id) throw new Error("请先登录再使用文件柜");
    return id + "/";
  }

  // 只在 http(s) 环境里才做「代理→直连」切换，避免本地预览时报错刷屏
  async function fetchBinary(path, headers) {
    const modes = transport
      ? [transport].concat(transport === "proxy" ? ["direct"] : ["proxy"])
      : (proxyUsable() ? ["proxy", "direct"] : ["direct"]);
    let lastErr = null;
    for (const mode of modes) {
      try {
        const r = await buildRequest(path, { headers }, mode);
        if (mode === "proxy" && !r.headers.get("x-sb-proxy")) { lastErr = new Error("本站中转不可用"); continue; }
        if (r.ok) { transport = mode; return r; }
        const t = await r.text().catch(() => "");
        lastErr = new Error(t || ("HTTP " + r.status));
      } catch (e) { lastErr = e; }
    }
    throw new Error("下载失败：" + (lastErr ? lastErr.message : "未知"));
  }

  async function cabinet(action, opts = {}) {
    const response = await fetch("/api/files?action=" + action, {
      method: opts.method || "GET",
      headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "文件请求失败");
    return data;
  }

  async function filesList() {
    return cabinet("list");
  }

  async function fileUpload(file, name) {
    const signed = await cabinet("sign", { method: "POST", body: { name, size: file.size } });
    const response = await fetch(signed.upload, { method: "PUT", headers: { ...signed.headers, "Content-Type": file.type || "application/octet-stream" }, body: file });
    if (!response.ok) throw new Error("上传失败 (" + response.status + ")");
    return cabinet("commit", { method: "POST", body: { name, ticket: signed.ticket } });
  }

  async function fileUrl(name, provider = "supabase") {
    if (provider === "managed") {
      const response = await fetch("/api/files?action=file&provider=managed&name=" + encodeURIComponent(name), { headers: { Authorization: await authHeader() } });
      if (!response.ok) throw new Error("文件下载失败 (" + response.status + ")");
      return URL.createObjectURL(await response.blob());
    }
    const r = await fetchBinary(
      "/storage/v1/object/" + BUCKET + "/" + encPath(myFolder() + name),
      { Authorization: await authHeader() }
    );
    return URL.createObjectURL(await r.blob());
  }

  async function fileDel(name, provider = "supabase") {
    if (provider !== "managed") throw new Error("旧文件受保护，不能删除");
    return cabinet("file&provider=managed&name=" + encodeURIComponent(name), { method: "DELETE" });
  }

  return {
    enabled,
    cfg: CFG,
    signUp, signIn, signOut, user, userId, profile, isAdmin,
    siteText, saveSiteText,
    notesList, noteAdd, noteDel,
    chatsList, chatSave, chatDel,
    msgList, msgAdd, msgDel,
    filesList, fileUpload, fileUrl, fileDel,
    toEmail
  };
})();
