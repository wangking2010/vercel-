/* ============ 镇中记忆宝账号系统：全站共用登录态 ============
   登录态 = localStorage 里的 mb_token / mb_user
   - MB.api(path, options)  → 带 Bearer 调 /api/mb/*
   - MB.session()           → 当前会话（带缓存）
   - MB.logout()            → 登出并回引导页
   ============================================================ */
(function () {
  const BASE = "/api/mb";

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
  function session(force) {
    if (sessionPromise && !force) return sessionPromise;
    sessionPromise = api("/session").catch(error => {
      sessionPromise = null;
      throw error;
    });
    return sessionPromise;
  }

  function saveLogin(data) {
    localStorage.setItem("mb_token", data.token);
    localStorage.setItem("mb_user", JSON.stringify({ name: data.name, admin: !!data.admin }));
  }

  function logout() {
    const t = token();
    if (t) api("/logout", { method: "POST" }).catch(() => {});
    localStorage.removeItem("mb_token");
    localStorage.removeItem("mb_user");
    location.href = "welcome.html";
  }

  /** 校验登录态，无效则回引导页；有效则把会话挂到 window.MB_USER */
  async function requireAuth() {
    if (!token()) { location.replace("welcome.html"); return null; }
    try {
      const s = await session();
      if (!s.user) throw new Error("empty");
      window.MB_USER = s;
      document.dispatchEvent(new CustomEvent("mb-session", { detail: s }));
      return s;
    } catch (_) {
      localStorage.removeItem("mb_token");
      localStorage.removeItem("mb_user");
      location.replace("welcome.html");
      return null;
    }
  }

  window.MB = { BASE, token, cachedUser, api, session, saveLogin, logout, requireAuth };
})();
