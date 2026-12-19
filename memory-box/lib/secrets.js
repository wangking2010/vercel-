/* ============================================================
   用户自带 API 密钥的加密存取

   - 优先用 MB_SECRET_KEY 派生的 AES-256-GCM 密钥加密后才入库
   - 没配 MB_SECRET_KEY 时，自动从服务端已有的密钥（Supabase
     service role key）派生，保证零配置也能用；密文带版本前缀，
     以后补上 MB_SECRET_KEY 也不影响解出旧数据
   - 数据库里永远没有明文，接口也永远不把密钥回传给前端
   ============================================================ */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { select, insert, remove } from "./supa.js";

/* 每个版本的派生材料；顺序即优先级 */
const SOURCES = [
  { version: "v1", env: "MB_SECRET_KEY", salt: "mb-secrets-v1" },
  {
    version: "v2",
    env: "SUPABASE_SERVICE_ROLE_KEY",
    salt: "mb-secrets-fallback-v1"
  }
];

const cache = new Map();

function materialFor(source) {
  if (cache.has(source.version)) return cache.get(source.version);
  const raw = (process.env[source.env] || "").trim();
  if (!raw) return null;
  const key = scryptSync(raw, source.salt, 32);
  cache.set(source.version, key);
  return key;
}

/** 当前可用于加密的来源（优先级最高且已配置的那个） */
function activeSource() {
  for (const source of SOURCES) {
    if (materialFor(source)) return source;
  }
  return null;
}

export function encrypt(plain) {
  const source = activeSource();
  if (!source) throw new Error("缺少可用的加密材料，请配置 MB_SECRET_KEY");
  const key = materialFor(source);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return [
    source.version,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    data.toString("base64")
  ].join(".");
}

export function decrypt(payload) {
  const [version, iv, tag, data] = String(payload).split(".");
  if (!version || !iv || !tag || !data) throw new Error("密文格式无效");

  /* 先按密文自己声明的版本解，解不开再试其他已配置的来源 */
  const order = SOURCES.filter((source) => source.version === version)
    .concat(SOURCES.filter((source) => source.version !== version));

  let lastError = null;
  for (const source of order) {
    const key = materialFor(source);
    if (!key) continue;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([
        decipher.update(Buffer.from(data, "base64")),
        decipher.final()
      ]).toString("utf8");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("没有可用的解密材料");
}

/** 是否具备保存密钥的能力（用于前端提示，不暴露具体变量） */
export function canStoreSecrets() {
  return !!activeSource();
}

/** 当前是否退化为内置派生（提示管理员补 MB_SECRET_KEY） */
export function usingBuiltinMaterial() {
  const source = activeSource();
  return !!source && source.version === "v2";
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
