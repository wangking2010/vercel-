(function () {
  "use strict";
  if (window.SiteAI) return;
  const storageKey = "site_ai_token_v1";
  let token = "";
  try { token = sessionStorage.getItem(storageKey) || ""; } catch (_) {}
  const loginToken = () => {
    try { return localStorage.getItem("mb_token") || ""; } catch (_) { return ""; }
  };
  const nativeFetch = window.fetch.bind(window);

  window.SiteAI = {
    async fetch(input, init, transport = nativeFetch) {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.origin !== location.origin || !["/api/chat", "/api/check"].includes(url.pathname) || url.search || url.hash) {
        throw new Error("站点口令仅能发送到本站 AI 接口，且不能放入 URL。");
      }
      const headers = new Headers(init?.headers || (typeof input === "object" ? input.headers : undefined));
      // 已登录记忆宝的账号直接用登录态，不再问口令。
      const auth = loginToken();
      if (auth) {
        headers.set("Authorization", "Bearer " + auth);
      } else {
        if (!token) {
          const value = window.prompt("请输入站点 AI 共享口令（仅保存在当前标签页会话，关闭后清除）：");
          if (!value) throw new Error("已取消：使用 AI 需要站点口令，或先用记忆宝账号登录。");
          if (value.length > 4096 || /[^\x20-\x7e]/.test(value)) throw new Error("站点口令须为不超过 4096 字符的可打印 ASCII 字符。");
          token = value;
          try { sessionStorage.setItem(storageKey, token); } catch (_) {}
        }
        headers.set("x-site-token", token);
      }
      const response = await transport(input, { ...init, headers, redirect: "error" });
      if (response.status === 401) {
        token = "";
        try { sessionStorage.removeItem(storageKey); } catch (_) {}
      }
      return response;
    }
  };
})();
