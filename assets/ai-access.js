/* ============ 站点 AI 访问层：只认记忆宝登录态 ============
   - 不再有“站点口令”，也不再弹输入框
   - 直接把 localStorage 里的 mb_token 作为 Authorization 发出去
   - 只在 /api/chat、/api/check 两个同源接口上使用
   ============================================================ */
(function () {
  "use strict";
  if (window.SiteAI) return;
  const loginToken = () => {
    try { return localStorage.getItem("mb_token") || ""; } catch (_) { return ""; }
  };
  const nativeFetch = window.fetch.bind(window);

  window.SiteAI = {
    async fetch(input, init, transport = nativeFetch) {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.origin !== location.origin || !["/api/chat", "/api/check", "/api/pool"].includes(url.pathname) || url.search || url.hash) {
        throw new Error("AI 请求只能发往本站 /api/chat、/api/check 与 /api/pool。");
      }
      const auth = loginToken();
      if (!auth) throw new Error("请先用记忆宝账号登录后再使用 AI。");
      const headers = new Headers(init?.headers || (typeof input === "object" ? input.headers : undefined));
      headers.set("Authorization", "Bearer " + auth);
      return transport(input, { ...init, headers, redirect: "error" });
    }
  };
})();
