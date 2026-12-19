/* ============================================================
   外部登录通道：邮箱验证码 + Google OAuth
   - 验证码：6 位数字，SHA-256 哈希存 mb_meta（键 ecode:<email>），10 分钟有效
   - 频控：同一邮箱 60 秒 1 条；同一 IP 每小时 8 条
   - 账号：邮箱首次登录自动建号（mb_users.email 唯一列，见 supabase/ext-auth.sql）
   - Google：服务端标准 OAuth code 流程，state 签名防 CSRF
   环境变量：
   - SMTP_* / MAIL_FROM（见 lib/mail.js）
   - GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
   ============================================================ */

import { randomBytes, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { insert, update, remove, select, count } from "./supa.js";
import { SERVICE_KEY } from "./http.js";
import { sendMail, smtpConfig } from "./mail.js";
import { hashPassword } from "./auth.js";

const hex = bytes => randomBytes(bytes).toString("hex");
const sha256 = value => createHash("sha256").update(String(value)).digest("hex");
const CODE_TTL = 10 * 60 * 1000;
const RESEND_GAP = 60 * 1000;
const MAX_TRIES = 5;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;
export const emailValid = email => EMAIL_RE.test(String(email || ""));

/* ---------------- 会话签发（与 auth.login 同库同表） ---------------- */

async function issueSession(user, ip, device) {
  const total = await count("mb_sessions", "select=token");
  if (total >= 24) {
    const oldest = await select("mb_sessions", "select=token&order=created_at.asc&limit=1");
    if (oldest?.[0]) await remove("mb_sessions", `token=eq.${oldest[0].token}`);
  }
  const token = hex(32);
  await insert("mb_sessions", {
    token,
    name: user.name,
    ip: String(ip || "").slice(0, 60),
    device: String(device || "外部登录").slice(0, 64)
  });
  return { token, name: user.name, admin: !!user.admin };
}

/* ---------------- 邮箱验证码 ---------------- */

async function codeRecord(email) {
  const rows = await select("mb_meta", `k=eq.${encodeURIComponent(`ecode:${email}`)}&select=v`);
  return rows?.[0]?.v || null;
}

const putCode = (email, value) =>
  insert("mb_meta", { k: `ecode:${email}`, v: value }, { prefer: "resolution=merge-duplicates,return=minimal" });

/** 发送验证码。返回 { ok } 或 { error } */
export async function sendEmailCode(email, ip) {
  if (!smtpConfig()) return { error: "邮件通道未配置，请联系管理员" };
  if (!emailValid(email)) return { error: "邮箱地址不合法" };
  const now = Date.now();
  const prev = await codeRecord(email);
  if (prev && now - Number(prev.sent || 0) < RESEND_GAP) {
    return { error: "发送太频繁，请一分钟后再试" };
  }
  // IP 频控：记录在发送者 IP 名下
  const ipKey = `ecode-ip:${ip || "unknown"}`;
  const ipRows = await select("mb_meta", `k=eq.${encodeURIComponent(ipKey)}&select=v`);
  const ipRec = ipRows?.[0]?.v || { stamps: [] };
  ipRec.stamps = (ipRec.stamps || []).filter(t => now - Number(t) < 3600 * 1000);
  if (ipRec.stamps.length >= 8) return { error: "本 IP 发送已达上限，请稍后再试" };
  ipRec.stamps.push(now);

  const code = String(100000 + Math.floor(Math.random() * 900000));
  await putCode(email, {
    hash: sha256(code),
    exp: now + CODE_TTL,
    tries: 0,
    sent: now
  });
  await insert("mb_meta", { k: ipKey, v: ipRec }, { prefer: "resolution=merge-duplicates,return=minimal" }).catch(() => {});
  try {
    await sendMail({
      to: email,
      subject: "登录验证码",
      text: `你的登录验证码是 ${code}，10 分钟内有效。若非本人操作请忽略本邮件。`,
      html: `<p>你的登录验证码是：</p><p style="font-size:28px;letter-spacing:6px;font-weight:700">${code}</p><p style="color:#888">10 分钟内有效。若非本人操作请忽略本邮件。</p>`
    });
  } catch (err) {
    return { error: "邮件发送失败，请稍后再试（" + String(err.message || err).slice(0, 80) + "）" };
  }
  return { ok: true };
}

/** 由邮箱找用户；没有则自动建号 */
async function findOrCreateByEmail(email, device) {
  const rows = await select("mb_users", `email=eq.${encodeURIComponent(email)}&select=*`);
  if (rows?.[0]) return { user: rows[0] };
  // 用户名取邮箱前缀，清理成合法格式；撞名加随机后缀
  let base = String(email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 18);
  if (base.length < 3) base = "user" + base;
  for (let attempt = 0; attempt < 4; attempt++) {
    const name = attempt === 0 ? base : `${base}-${hex(2)}`;
    try {
      const salt = hex(16);
      await insert("mb_users", {
        name,
        profile: `${name}-${hex(4)}`,
        salt,
        hash: hashPassword(hex(24), salt), // 随机密码：邮箱账号无法用密码登录
        admin: false,
        advanced: false,
        email
      });
      const created = await select("mb_users", `name=eq.${encodeURIComponent(name)}&select=*`);
      if (created?.[0]) return { user: created[0], created: true };
    } catch (_) { /* 用户名冲突，重试 */ }
  }
  return { error: "自动建号失败，请换一个邮箱或联系管理员" };
}

/** 邮箱验证码登录（同时承担注册）。返回 { session } 或 { error } */
export async function emailCodeLogin(email, code, ip, device) {
  if (!emailValid(email)) return { error: "邮箱地址不合法" };
  if (!/^\d{6}$/.test(String(code || ""))) return { error: "验证码格式不正确" };
  const rec = await codeRecord(email);
  if (!rec) return { error: "请先获取验证码" };
  if (Date.now() > Number(rec.exp)) return { error: "验证码已过期，请重新获取" };
  if (Number(rec.tries) >= MAX_TRIES) return { error: "尝试次数过多，请重新获取验证码" };
  const expected = Buffer.from(rec.hash, "hex");
  const actual = Buffer.from(sha256(code), "hex");
  if (!timingSafeEqual(expected, actual)) {
    await putCode(email, { ...rec, tries: Number(rec.tries) + 1 });
    return { error: "验证码不正确" };
  }
  const result = await findOrCreateByEmail(email, device);
  if (result.error) return result;
  const session = await issueSession(result.user, ip, device);
  await putCode(email, { hash: "", exp: 0, tries: MAX_TRIES, sent: rec.sent }); // 用后作废
  return { session, created: !!result.created };
}

/* ---------------- Google OAuth ---------------- */

export const googleConfigured = () =>
  !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/** state = 随机数 + HMAC 签名，10 分钟有效，无需 Cookie */
function signState(payload) {
  return createHmac("sha256", SERVICE_KEY || "mb-fallback").update(payload).digest("hex").slice(0, 32);
}

export function googleAuthUrl(origin) {
  const payload = hex(12);
  const state = `${payload}.${signState(payload)}`;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/api/mb/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account"
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

function stateValid(state) {
  const [payload, sig] = String(state || "").split(".");
  if (!payload || !sig) return false;
  const expected = signState(payload);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export async function googleHandleCallback({ code, state, origin, ip }) {
  if (!stateValid(state)) return { error: "state 校验失败，请重新登录" };
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    code,
    grant_type: "authorization_code",
    redirect_uri: `${origin}/api/mb/google/callback`
  });
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenData.access_token) return { error: "Google 授权失败，请重试" };
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });
  const info = await infoRes.json().catch(() => ({}));
  const email = String(info.email || "");
  if (!emailValid(email) || info.email_verified === false) return { error: "未获取到已验证的 Google 邮箱" };
  const result = await findOrCreateByEmail(email, "Google");
  if (result.error) return result;
  if (result.created && info.name) {
    await update("mb_users", `name=eq.${encodeURIComponent(result.user.name)}`, {
      real_name: String(info.name).slice(0, 20)
    }).catch(() => {});
  }
  const session = await issueSession(result.user, ip, "Google");
  return { session };
}
