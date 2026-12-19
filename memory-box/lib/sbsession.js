/* ============================================================
   /api/mb/sbsession —— 记忆宝账号 ⇄ Supabase 会话桥

   全站只有一套账号：mb_users（记忆宝/棕羽/聊天室共用）。
   但笔记、对话记录、留言板、文件柜这些老数据仍存在 Supabase 的
   表里，靠 Supabase 自己的会话（JWT）做行级权限。

   所以登录后由服务端用 service_role 为该账号“对齐”一个 Supabase
   账号（邮箱 = 用户名@域名，密码由服务端密钥派生，永不下发），
   再换回一个正常的 Supabase 会话给浏览器。
   —— 浏览器只知道记忆宝账号，服务器负责两边对齐。
   ============================================================ */

import { createHash } from "node:crypto";
import { identity } from "./auth.js";
import { SUPABASE_URL, SERVICE_KEY, json, fail } from "./http.js";

const MAIL_DOMAIN = process.env.SB_MAIL_DOMAIN || "users.qwwq.site";

const emailOf = name => `${String(name).toLowerCase()}@${MAIL_DOMAIN}`;
const passwordOf = name => createHash("sha256").update(`mb-sb|${name}|${SERVICE_KEY}`).digest("hex").slice(0, 48);

function authHeaders() {
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };
}

async function passwordGrant(email, password) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "error"
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  return data && data.access_token ? data : null;
}

async function findUserId(email) {
  for (let page = 1; page <= 10; page++) {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=200`, {
      headers: authHeaders(),
      redirect: "error"
    });
    if (!response.ok) throw Object.assign(new Error("读取 Supabase 账号失败"), { status: 502 });
    const data = await response.json().catch(() => ({}));
    const users = Array.isArray(data.users) ? data.users : [];
    const hit = users.find(row => String(row.email || "").toLowerCase() === email);
    if (hit) return hit.id;
    if (users.length < 200) return null;
  }
  return null;
}

export default async function sbsession(req, res) {
  if (!SUPABASE_URL || !SERVICE_KEY) return fail(res, 503, "服务器尚未配置 Supabase");
  const user = await identity(req).catch(() => null);
  if (!user) return fail(res, 401, "请先用记忆宝账号登录");
  if (req.method !== "POST" && req.method !== "GET") return fail(res, 405, "不支持的请求方法");

  const email = emailOf(user.name);
  const password = passwordOf(user.name);

  try {
    let session = await passwordGrant(email, password);
    if (!session) {
      const existing = await findUserId(email);
      if (existing) {
        const patch = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${existing}`, {
          method: "PUT",
          headers: authHeaders(),
          body: JSON.stringify({ password, email_confirm: true }),
          redirect: "error"
        });
        if (!patch.ok) throw Object.assign(new Error("对齐 Supabase 账号失败"), { status: 502 });
      } else {
        const created = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { username: user.name } }),
          redirect: "error"
        });
        if (!created.ok) throw Object.assign(new Error("创建 Supabase 账号失败"), { status: 502 });
      }
      session = await passwordGrant(email, password);
      if (!session) throw Object.assign(new Error("Supabase 会话创建失败"), { status: 502 });
    }
    return json(res, {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_in: session.expires_in || 3600,
      user: session.user,
      name: user.name,
      admin: !!user.admin
    });
  } catch (error) {
    return fail(res, error.status || 500, error.status ? error.message : "会话桥接失败");
  }
}
