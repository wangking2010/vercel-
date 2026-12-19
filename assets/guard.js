/* ============ 全站登录门禁 ============
   未登录（本地没有记忆宝 token）一律回引导页 welcome.html；
   已登录则后台校验会话有效性，失效自动清掉并回引导页。
   用法：在受保护页面的 <head> 里最早引入：
     <script src="assets/mb-auth.js"></script>
     <script src="assets/guard.js"></script>
   ============================================================ */
(function () {
  const token = localStorage.getItem("mb_token");
  if (!token) {
    location.replace("welcome.html");
    return;
  }
  window.addEventListener("DOMContentLoaded", () => {
    fetch("/api/mb/session", { headers: { Authorization: "Bearer " + token } })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(s => {
        if (!s || !s.user) throw new Error("empty");
        window.MB_USER = s;
        document.dispatchEvent(new CustomEvent("mb-session", { detail: s }));
      })
      .catch(() => {
        localStorage.removeItem("mb_token");
        localStorage.removeItem("mb_user");
        location.replace("welcome.html");
      });
  });
})();
