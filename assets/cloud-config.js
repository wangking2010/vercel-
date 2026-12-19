/* ============================================================
   云端配置 —— 这两行填上 Supabase 的值就生效
   在 Supabase 控制台 → Project Settings → API 里能找到：
     Project URL       → 填到 url
     anon public key   → 填到 anonKey
   这两样都是“公开”信息，放在网页里是安全的（真正的权限由数据库策略控制）。
   千万不要把 service_role key 填进来。
   ============================================================ */
window.CLOUD_CONFIG = {
  url: "https://uwxzymouxrfnmzdvjoxb.supabase.co",
  anonKey: "sb_publishable_u3gPlWZt19vXLEKUjOnZ5w_UA5vZj_n",
  // 用户名登录时，内部转换成的邮箱后缀（不用改）
  mailDomain: "users.qwwq.site"
};
