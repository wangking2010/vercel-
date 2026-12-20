/* ============================================================
   账号、会话、临时访问令牌（对应固件 firmware/main/auth.c）

   - 密码：PBKDF2-SHA256，12 万次迭代，每个账号独立盐
   - 会话：随机 32 字节 token，存在数据库里，可随时吊销
   - 预览令牌：给 <img>/<video> 这种没法带 Authorization 头的请求用
   ============================================================ */

import { randomBytes, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { db, insert, update, remove, select, count } from "./supa.js";
import { userValid } from "./policy.js";
import { ADMIN_PASSWORD } from "./http.js";

const ITERATIONS = 120000;
const MAX_SESSIONS = 24;

const hex = bytes => randomBytes(bytes).toString("hex");

export function hashPassword(password, salt) {
  return pbkdf2Sync(String(password), salt, ITERATIONS, 32, "sha256").toString("hex");
}

// Site ownership requires the existing server-side admin grant, not just a name.
export function accountRoles(row, ownerReady = false) {
  if (row.name === 'admin' && ownerReady) return { admin: false, advanced: false, owner: false };
  const admin = !row.disabled && row.admin === true;
  const owner = admin && row.name === "qwwq";
  return { admin, owner, advanced: !row.disabled && (owner || row.advanced === true) };
}

async function ownerReady() {
  const rows = await select('mb_users', 'name=eq.qwwq&select=name,admin,disabled');
  return rows?.[0]?.admin === true;
}
export async function effectiveRoles(row) {
  return accountRoles(row, row.name === 'admin' && await ownerReady());
}

export async function getUser(name) {
  if (!name) return null;
  const rows = await select("mb_users", `name=eq.${encodeURIComponent(name)}&select=*`);
  return rows?.[0] || null;
}

/** 服务端首次访问时确保 admin 存在（初始密码 zzhdzj，可在维护后台修改） */
export async function ensureAdmin() {
  const rows = await select("mb_users", "select=name&limit=1");
  if (rows && rows.length) return;
  const salt = hex(16);
  await insert(
    "mb_users",
    {
      name: "admin",
      profile: `admin-${hex(4)}`,
      salt,
      hash: hashPassword(ADMIN_PASSWORD, salt),
      admin: true,
      advanced: true
    },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  ).catch(() => {});
}

export async function register(name, password, extras = {}) {
  if (!userValid(name)) return { error: "注册失败：用户名需为 3–24 位小写字母、数字、下划线或短横线" };
  if (typeof password !== "string" || password.length < 6 || password.length > 128) {
    return { error: "注册失败：密码至少 6 位" };
  }
  const realName = String(extras.realName || "").trim().slice(0, 20);
  const gender = ["男", "女", "保密"].includes(extras.gender) ? extras.gender : "";
  const existing = await getUser(name);
  if (existing) return { error: "注册失败：用户名已被占用" };
  const salt = hex(16);
  const profile = `${name}-${hex(4)}`;
  try {
    await insert("mb_users", {
      name,
      profile,
      salt,
      hash: hashPassword(password, salt),
      admin: false,
      advanced: false,
      real_name: realName,
      gender
    });
  } catch (_) {
    return { error: "注册失败：用户名已被占用" };
  }
  return { name, profile };
}

export async function login(name, password, ip, device) {
  const user = await getUser(name);
  if (!user || user.disabled) return null;
  const expected = Buffer.from(user.hash, "hex");
  const actual = Buffer.from(hashPassword(password, user.salt), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  const total = await count("mb_sessions", "select=token");
  if (total >= MAX_SESSIONS) {
    const oldest = await select("mb_sessions", "select=token&order=created_at.asc&limit=1");
    if (oldest?.[0]) await remove("mb_sessions", `token=eq.${oldest[0].token}`);
  }
  const token = hex(32);
  await insert("mb_sessions", {
    token,
    name: user.name,
    ip: String(ip || "").slice(0, 60),
    device: String(device || "").slice(0, 64)
  });
  return { token, name: user.name, ...await effectiveRoles(user) };
}

export async function logout(token) {
  if (token) await remove("mb_sessions", `token=eq.${encodeURIComponent(token)}`);
}

/** Authorization: Bearer <token> → {name, profile, admin, advanced, token} | null */
export async function identity(req) {
  const header = String(req.headers.authorization || "");
  const match = /^Bearer\s+([0-9a-f]{64})$/i.exec(header);
  if (!match) return null;
  const sessions = await select("mb_sessions", `token=eq.${match[1]}&select=token,name`);
  const session = sessions?.[0];
  if (!session) return null;
  const user = await getUser(session.name);
  if (!user || user.disabled) return null;
  return {
    name: user.name,
    profile: user.profile,
    ...await effectiveRoles(user),
    realName: user.real_name || "",
    gender: user.gender || "",
    bio: user.bio || "",
    token: session.token
  };
}

/** 用户列表（登录用户可见；不含真实姓名等私密信息） */
export async function listPublic() {
  const rows = await select(
    "mb_users",
    "select=name,profile,admin,gender,bio,disabled,created_at&order=created_at.asc&limit=200"
  );
  const ready = await ownerReady();
  return (rows || [])
    .filter(row => !row.disabled)
    .map(row => ({
      name: row.name,
      admin: accountRoles(row, ready).admin, owner: accountRoles(row, ready).owner,
      gender: row.gender || "保密",
      bio: row.bio || "",
      joined: row.created_at
    }));
}

export async function setPassword(name, password) {
  if (typeof password !== "string" || password.length < 6) return false;
  const salt = hex(16);
  await update("mb_users", `name=eq.${encodeURIComponent(name)}`, {
    salt,
    hash: hashPassword(password, salt)
  });
  // 改完密码把该账号的其它会话全部踢掉，只保留当前这次请求已通过校验的会话
  await remove("mb_sessions", `name=eq.${encodeURIComponent(name)}`);
  return true;
}

export async function setAdvanced(name, advanced) {
  await update("mb_users", `name=eq.${encodeURIComponent(name)}`, { advanced: !!advanced });
}

export async function listUsers() {
  const rows = await select("mb_users", "select=name,profile,admin,advanced,disabled&order=name.asc");
  const ready = await ownerReady();
  return (rows || []).map(row => ({
    name: row.name,
    disabled: !!row.disabled,
    profile: row.profile,
    ...accountRoles(row, ready)
  }));
}

export async function listSessions() {
  const rows = await select("mb_sessions", "select=name,ip,device&order=created_at.desc&limit=32");
  return (rows || []).map(row => ({ user: row.name, ip: row.ip || "", device: row.device || "" }));
}

/** 给媒体请求签发的临时令牌（10 分钟） */
export async function grantPreview(id, path) {
  const token = hex(32);
  await insert("mb_grants", {
    token,
    path,
    profile: id ? id.profile : "",
    admin: !!(id && id.admin),
    advanced: !!(id && id.advanced),
    until: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  });
  return token;
}

export async function resolveGrant(token) {
  if (!/^[0-9a-f]{64}$/i.test(String(token || ""))) return null;
  const rows = await select("mb_grants", `token=eq.${token}&select=*`);
  const row = rows?.[0];
  if (!row) return null;
  if (new Date(row.until).getTime() < Date.now()) return null;
  if (row.profile || row.admin || row.advanced) {
    if (!row.profile) return null;
    const users = await select('mb_users', `profile=eq.${encodeURIComponent(row.profile)}&select=name,admin,advanced,disabled`);
    if (!users?.[0] || users[0].disabled) return null;
    const roles = await effectiveRoles(users[0]);
    if ((row.admin && !roles.admin) || (row.advanced && !roles.advanced)) return null;
  }
  return row;
}
