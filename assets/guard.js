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
  if (!window.MB) {
    window.addEventListener('DOMContentLoaded', () => {
      const retry = document.createElement('button');
      retry.textContent = '账号组件加载失败，点击重试';
      retry.onclick = () => location.reload();
      document.body.replaceChildren(retry);
    });
    return;
  }
  // Start early, but publish the event only after page listeners are installed.
  window.MB.session().catch(() => {});
  window.addEventListener('DOMContentLoaded', () => window.MB.requireAuth(), { once: true });
})();
