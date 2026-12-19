/* ============================================================
   Supabase 访问层（只用 fetch，不装任何依赖）

   - db()      → PostgREST（表格读写）
   - storage*  → Object Storage（文件本体）
   两张表之外的东西一律不碰，权限全部由服务端 service_role 判定，
   浏览器永远拿不到 service_role。
   ============================================================ */

import { SUPABASE_URL, SERVICE_KEY, BUCKET } from "./http.js";
import { newLocation, b2Request, b2UploadURL, b2Copy } from "./b2.mjs";
import { randomUUID, createHash } from "node:crypto";

export function newStorage(path, owner, namespace = "memory") {
  const principal = owner || path.split("/").slice(0, 3).join("/");
  return newLocation(namespace, principal) || {
    provider: "supabase", bucket: namespace === "cabinet" ? "files" : BUCKET,
    key: `_managed/${createHash("sha256").update(principal).digest("hex")}/${randomUUID()}`, managed: true
  };
}

function supaLocation(path, location) {
  if (location && (location.provider !== "supabase" || ![BUCKET, "files"].includes(location.bucket) || typeof location.key !== "string" || !/^_(managed|uploads)\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9-]+$/.test(location.key))) {
    throw Object.assign(new Error("未知存储定位，已停止操作"), { status: 503 });
  }
  return objectKey(location ? location.key : path);
}

function authHeaders(extra = {}) {
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, ...extra };
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const error = new Error(`Supabase ${response.status}: ${detail.slice(0, 300)}`);
    error.status = response.status;
    error.detail = detail;
    throw error;
  }
  return response;
}

/* ---------------- PostgREST ---------------- */

/** query 形如 "name=eq.admin&select=*" */
export async function db(table, query = "", options = {}) {
  const {
    method = "GET",
    body,
    prefer = method === "GET" ? undefined : "return=representation",
    headers = {},
    signal
  } = options;
  const url = `${SUPABASE_URL}/rest/v1/${table}${query ? (query.startsWith("?") ? query : "?" + query) : ""}`;
  const response = await request(url, {
    method,
    headers: authHeaders({
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers
    }),
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(signal ? { signal } : {})
  });
  if (method === "HEAD" || response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export const select = (table, query) => db(table, query);

export function insert(table, rows, options = {}) {
  return db(table, "", { method: "POST", body: rows, ...options });
}

export function update(table, query, patch, options = {}) {
  return db(table, query, { method: "PATCH", body: patch, ...options });
}

export function remove(table, query) {
  return db(table, query, { method: "DELETE", prefer: "return=minimal" });
}

/** count=exact + Range 取总数（PostgREST 把总数放在 Content-Range 头里） */
export async function count(table, query) {
  const url = `${SUPABASE_URL}/rest/v1/${table}?${query}`;
  const response = await request(url, {
    method: "HEAD",
    headers: authHeaders({ Prefer: "count=exact", Range: "0-0" })
  });
  const range = response.headers.get("content-range") || "*/0";
  return Number(range.split("/")[1] || 0);
}

/* ---------------- Storage ---------------- */

const encodeKey = path => path.split("/").map(encodeURIComponent).join("/");

/** 文件名 → 桶内 key：去掉开头的 /，逐段编码 */
export function objectKey(path) {
  return encodeKey(String(path || "").replace(/^\/+/, ""));
}

export async function storagePut(path, buffer, contentType = "application/octet-stream", location) {
  if (location?.provider === "b2") return b2Request(location, "PUT", { body: buffer, headers: { "Content-Type": contentType } });
  const url = `${SUPABASE_URL}/storage/v1/object/${location?.bucket || BUCKET}/${supaLocation(path, location)}`;
  await request(url, {
    method: "POST",
    headers: authHeaders({
      "Content-Type": contentType,
      "x-upsert": "true",
      "Cache-Control": "max-age=0"
    }),
    body: buffer
  });
}

/**
 * 直传签名：给浏览器一个只能往这一个 key 写的临时地址，
 * 上传走浏览器 → Storage 的直连，不经过云函数，因此不受 4.5 MB 请求体上限限制。
 */
export async function storageSignedUpload(path, expiresIn = 7200, location) {
  if (location?.provider === "b2") return { upload: await b2UploadURL(location), expires: 600, headers: { "x-amz-acl": "private" } };
  const url = `${SUPABASE_URL}/storage/v1/object/upload/sign/${location?.bucket || BUCKET}/${supaLocation(path, location)}`;
  const response = await request(url, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ expiresIn })
  });
  const data = await response.json();
  const relative = String(data?.url || "");
  // Storage 返回的是 /object/upload/sign/... 相对路径
  const upload = relative.startsWith("http") ? relative : `${SUPABASE_URL}/storage/v1${relative}`;
  return { upload, token: data?.token || "" };
}

export async function storageGet(path, range, location) {
  if (location?.provider === "b2") return b2Request(location, "GET", { headers: range ? { Range: range } : {} });
  const url = `${SUPABASE_URL}/storage/v1/object/${location?.bucket || BUCKET}/${supaLocation(path, location)}`;
  const headers = authHeaders();
  if (range) headers.Range = range;
  return fetch(url, { headers });
}

export async function storageHead(path, location) {
  if (location?.provider === "b2") return b2Request(location, "HEAD");
  const url = `${SUPABASE_URL}/storage/v1/object/${location?.bucket || BUCKET}/${supaLocation(path, location)}`;
  return fetch(url, { method: "HEAD", headers: authHeaders() });
}

export async function storageDelete(paths, locations) {
  if (locations) {
    for (let i = 0; i < paths.length; i++) {
      const location = locations[i];
      if (!location) continue; // 无定位的旧对象永久保留。
      if (location.provider === "b2") await b2Request(location, "DELETE");
      else if (location.managed === true) {
        supaLocation(paths[i], location);
        await request(`${SUPABASE_URL}/storage/v1/object/${location.bucket}`, {
          method: "DELETE", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ prefixes: [location.key] })
        });
      } else supaLocation(paths[i], location);
    }
    return;
  }
  if (paths.length) throw Object.assign(new Error("删除必须提供受管对象定位，旧文件受保护"), { status: 409 });
}

export async function storageCopy(from, to, source, destination, version) {
  if (destination?.provider === "b2") {
    if (source?.provider === "b2") return b2Copy(source, destination, version);
    // 跨提供者的大文件不装入函数内存；旧对象只读，复制产生一个新对象。
    const upstream = await storageGet(from, undefined, source);
    if (!upstream.ok) throw Object.assign(new Error("源文件读取失败"), { status: 502 });
    const length = upstream.headers.get("content-length");
    if (!/^\d+$/.test(length || "")) {
      await upstream.body?.cancel();
      throw Object.assign(new Error("源文件缺少有效大小，无法流式复制"), { status: 502 });
    }
    await b2Request(destination, "PUT", {
      body: upstream.body,
      headers: { "Content-Length": length, "Content-Type": upstream.headers.get("content-type") || "application/octet-stream" }
    });
    return;
  }
  if (source?.provider === "b2") throw Object.assign(new Error("B2 文件复制需要 B2 配置"), { status: 503 });
  const sourceKey = supaLocation(from, source);
  const destinationKey = supaLocation(to, destination);
  const url = `${SUPABASE_URL}/storage/v1/object/copy`;
  await request(url, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      bucketId: source?.bucket || BUCKET,
      sourceKey: decodeURIComponent(sourceKey),
      destinationKey: decodeURIComponent(destinationKey)
    })
  });
}
