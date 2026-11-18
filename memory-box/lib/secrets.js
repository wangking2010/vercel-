/* ============================================================
   用户自带 API 密钥的加密存取

   - 密钥用 MB_SECRET_KEY（管理员在 Vercel 环境变量里配置）
     派生的 AES-256-GCM 密钥加密后才入库
   - 数据库里永远没有明文，接口也永远不把密钥回传给前端
   ============================================================ */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { select, insert, remove } from "./supa.js";

const MAGIC = "v1";
let cachedKey = null;

function keyMaterial() {
  const source = process.env.MB_SECRET_KEY || "";
  if (!source) throw new Error("管理员未配置 MB_SECRET_KEY，无法保存密钥");
  if (!cachedKey) cachedKey = scryptSync(source, "mb-secrets-v1", 32);
  return cachedKey;
}

function encrypt(plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyMaterial(), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return [MAGIC, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

function decrypt(payload) {
  const [magic, iv, tag, data] = String(payload).split(".");
  if (magic !== MAGIC || !iv || !tag || !data) throw new Error("密文格式无效");
  const decipher = createDecipheriv("aes-256-gcm", keyMaterial(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** 保存/覆盖用户密钥。返回 {} 或 {error} */
export async function setSecret(name, secret, provider = "") {
  const value = String(secret || "").trim();
  if (!value || value.length > 4096) return { error: "密钥格式无效" };
  let stored;
  try {
    stored = encrypt(value);
  } catch (error) {
    return { error: error.message };
  }
  await insert(
    "mb_secrets",
    { name, provider: String(provider || "").slice(0, 200), secret: stored },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
  return {};
}

/** 只返回“是否已设置”，绝不返回密钥本体 */
export async function secretStatus(name) {
  const rows = await select("mb_secrets", `name=eq.${encodeURIComponent(name)}&select=provider,updated_at`);
  const row = rows?.[0];
  return row ? { has: true, provider: row.provider, updated_at: row.updated_at } : { has: false, provider: "", updated_at: null };
}

/** 服务端内部使用：解出密钥（给 AI 转发层注入，不出服务器） */
export async function getSecret(name) {
  const rows = await select("mb_secrets", `name=eq.${encodeURIComponent(name)}&select=provider,secret`);
  const row = rows?.[0];
  if (!row) return null;
  try {
    return { provider: row.provider, secret: decrypt(row.secret) };
  } catch (_) {
    return null;
  }
}

export async function deleteSecret(name) {
  await remove("mb_secrets", `name=eq.${encodeURIComponent(name)}`);
  return {};
}
