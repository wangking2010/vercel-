/* ============ 镇中记忆宝账号系统：全站共用登录态 ============
   登录态 = localStorage 里的 mb_token / mb_user
   - MB.api(path, options)  → 带 Bearer 调 /api/mb/*
   - MB.session()           → 当前会话（带缓存）
   - MB.logout()            → 登出并回引导页
   ============================================================ */
(function () {
  const BASE = "/api/mb";
  if ('serviceWorker' in navigator && window.isSecureContext && /^\/(home|welcome)\.html$/.test(location.pathname)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/site-shell.js').catch(() => {});
    }, { once: true });
  }

  function token() { return localStorage.getItem("mb_token") || ""; }
  function cachedUser() {
    try { return JSON.parse(localStorage.getItem("mb_user")) || null; }
    catch (_) { return null; }
  }

  async function api(path, options = {}) {
    const headers = { ...options.headers };
    const t = token();
    if (t && !headers.Authorization) headers.Authorization = "Bearer " + t;
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.json);
      delete options.json;
    }
    const response = await fetch(BASE + path, { ...options, headers });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.json()).error || ""; } catch (_) {}
      const error = new Error(detail || ("请求失败 (" + response.status + ")"));
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  let sessionPromise = null;
  let owner, pending = false;
  async function identity(key) {
    for (let attempt = 0; ; attempt++) {
      if (token() !== key) throw new Error("账号已切换");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      try {
        const data = await api("/session?view=identity", { cache: "no-store", signal: controller.signal, redirect: "error" });
        if (typeof data?.user !== "string") throw new Error("会话响应异常");
        return data;
      } catch (error) {
        if (attempt || (error.status && error.status < 500)) throw error;
      } finally { clearTimeout(timer); }
      await new Promise(resolve => setTimeout(resolve, 450));
    }
  }
  function session(force) {
    const key = token();
    if (owner === key && sessionPromise && (pending || !force)) return sessionPromise;
    owner = key;
    pending = true;
    const request = identity(key).then(data => {
      if (token() !== key || sessionPromise !== request) throw new Error("账号已切换");
      try {
        if (data.user) localStorage.setItem("mb_user", JSON.stringify({ name: data.user, admin: data.admin === true, owner: data.owner === true }));
      } catch (_) { /* Cache is optional; server identity remains authoritative. */ }
      return data;
    }).catch(error => {
      if (sessionPromise === request) sessionPromise = null;
      throw error;
    }).finally(() => { if (request === sessionPromise) pending = false; });
    sessionPromise = request;
    return request;
  }

  function saveLogin(data) {
    localStorage.setItem("mb_token", data.token);
    localStorage.setItem("mb_user", JSON.stringify({ name: data.name, admin: !!data.admin, owner: data.owner === true }));
  }

  function logout() {
    const t = token();
    if (t) api("/logout", { method: "POST" }).catch(() => {});
    localStorage.removeItem("mb_token");
    localStorage.removeItem("mb_user");
    location.href = "/welcome.html";
  }

  /** 校验登录态，无效则回引导页；有效则把会话挂到 window.MB_USER */
  async function requireAuth() {
    const key = token();
    if (!key) { location.replace("/welcome.html"); return null; }
    try {
      const s = await session();
      if (key !== token()) return null;
      if (!s.user) throw Object.assign(new Error("未登录"), { status: 401 });
      if (window.MB_USER === s) return s;
      window.MB_USER = s;
      document.dispatchEvent(new CustomEvent("mb-session", { detail: s }));
      return s;
    } catch (error) {
      if (token() !== key) return null;
      if (error.status !== 401) {
        if (document.getElementById('mb-session-retry')) return null;
        const retry = document.createElement('button');
        retry.id = 'mb-session-retry';
        retry.textContent = '连接不稳定，登录状态未确认 · 点击重试';
        retry.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#253248;color:white;padding:12px;border:0;border-radius:12px;z-index:2147483647';
        retry.onclick = () => location.reload();
        document.body.appendChild(retry);
        return null;
      }
      localStorage.removeItem("mb_token");
      localStorage.removeItem("mb_user");
      location.replace("/welcome.html");
      return null;
    }
  }

  window.MB = { BASE, token, cachedUser, api, session, saveLogin, logout, requireAuth };
  // Only report presence, not URLs, keystrokes or activity content.
  if (typeof document !== 'undefined' && typeof document.hasFocus === 'function') {
    let active = Date.now(), last = 0;
    const beat = () => {
      const now = Date.now();
      if (!token() || document.hidden || !document.hasFocus() || now-active>90000 || now-last<25000) return;
      last=now;
      api('/presence',{method:'POST',json:{}}).catch(()=>{});
    };
    for (const event of ['pointerdown','keydown','scroll','focus']) window.addEventListener(event,()=>{active=Date.now();beat();},{passive:true,capture:true});
    document.addEventListener('mb-session',beat);
    setInterval(beat,30000);
  }
})();
