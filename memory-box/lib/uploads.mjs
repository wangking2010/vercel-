import { randomBytes } from "node:crypto";
import { insert, select, update, storageSignedUpload, storageHead, storageCopy, newStorage } from "./supa.js";
import { newLocation } from "./b2.mjs";

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

export async function issueUpload(owner, path, create, size, namespace = "memory") {
  if (!Number.isSafeInteger(size) || size <= 0) fail("文件大小无效");
  const token = randomBytes(32).toString("hex");
  const storage = newLocation(namespace, owner, true) || { provider: "supabase", bucket: namespace === "memory" ? (process.env.MB_BUCKET || "memory") : "files", key: `_uploads/${owner}/${token}`, managed: true };
  const signed = await storageSignedUpload(path, 600, storage);
  await insert("mb_uploads", { token, owner, path, create, size, namespace, storage, until: new Date(Date.now() + 600000).toISOString(), state: "pending" });
  return { upload: signed.upload, headers: signed.headers || { "x-upsert": "true" }, ticket: token, expires: 600 };
}

export async function uploadTicket(token, owner, path, create, namespace = "memory") {
  if (!/^[0-9a-f]{64}$/.test(token || "")) fail("缺少有效上传凭证");
  const rows = await select("mb_uploads", `token=eq.${token}&select=*`);
  const row = rows?.[0];
  if (!row || row.owner !== owner || row.path !== path || row.create !== create || row.namespace !== namespace || row.state !== "pending" || !Number.isFinite(Date.parse(row.until)) || Date.parse(row.until) <= Date.now()) fail("上传凭证已失效或不属于当前用户", 403);
  return row;
}

export async function completeUpload(ticket, register, maxSize) {
  const head = await storageHead(ticket.path, ticket.storage);
  if (head.status !== 200 || head.headers.has("content-range")) fail("文件尚未完整上传，请重试");
  const length = head.headers.get("content-length");
  const size = Number(length);
  if (!/^\d+$/.test(length || "") || !Number.isSafeInteger(size) || size <= 0 || size !== ticket.size || size > maxSize) fail("实际上传大小与声明不符或超过上限", 413);
  const version = head.headers.get("x-amz-version-id");
  if (ticket.storage.provider === "b2" && (!version || version === "null")) fail("B2 未返回对象版本，无法安全提交", 502);
  const storage = newStorage(ticket.path, ticket.owner, ticket.namespace);
  if (storage.provider !== ticket.storage.provider || storage.bucket !== ticket.storage.bucket) fail("存储配置已变化，请重新上传", 503);
  const claimed = await update("mb_uploads", `token=eq.${ticket.token}&state=eq.pending`, { state: "committing" });
  if (!claimed?.length) fail("上传凭证已使用", 409);
  // 提交到不同的随机对象名，旧 PUT URL 重放只能污染暂存对象。
  await storageCopy(ticket.path, ticket.path, ticket.storage, storage, version);
  const committed = await storageHead(ticket.path, storage);
  if (committed.status !== 200 || committed.headers.has("content-range") || committed.headers.get("content-length") !== String(size)) fail("存储复制校验失败，请重新上传", 502);
  await register(size, storage);
  await update("mb_uploads", `token=eq.${ticket.token}`, { state: "done" });
  return {};
}
