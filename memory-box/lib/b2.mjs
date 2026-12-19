import { createHash, createHmac, randomUUID } from "node:crypto";

const hash = value => createHash("sha256").update(value).digest("hex");
const hmac = (key, value) => createHmac("sha256", key).update(value).digest();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodedPath = key => key.split("/").map(encode).join("/");

export function b2Config() {
  const names = ["B2_ENDPOINT", "B2_REGION", "B2_BUCKET", "B2_KEY_ID", "B2_APP_KEY"];
  const values = names.map(name => process.env[name] || "");
  if (values.every(value => !value)) return null;
  if (values.some(value => !value)) throw Object.assign(new Error("B2 配置不完整，已停止写入"), { status: 503 });
  const [endpoint, region, bucket, keyId, appKey] = values;
  let url;
  try { url = new URL(endpoint); }
  catch { throw Object.assign(new Error("B2 endpoint 配置无效"), { status: 503 }); }
  if (url.origin !== `https://s3.${region}.backblazeb2.com` || url.pathname !== "/" || url.search || url.hash || url.username || url.password || !/^[a-z0-9-]+$/.test(bucket)) {
    throw Object.assign(new Error("B2 endpoint、region 或 bucket 配置无效"), { status: 503 });
  }
  return { endpoint: url.origin, region, bucket, keyId, appKey };
}

// SigV4：逐段编码对象名，查询参数按编码后的字节序排列；永不输出应用密钥。
export function presign(config, method, key = "", { expires = 600, headers = {}, query = {}, now = new Date() } = {}) {
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const scope = `${day}/${config.region}/s3/aws4_request`;
  const url = new URL(`${config.endpoint}/${encode(config.bucket)}${key ? "/" + encodedPath(key) : ""}`);
  const signed = { host: url.host, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")])) };
  const keys = Object.keys(signed).sort();
  const params = { ...query, "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${config.keyId}/${scope}`, "X-Amz-Date": date, "X-Amz-Expires": String(expires), "X-Amz-SignedHeaders": keys.join(";") };
  const canonicalQuery = Object.entries(params).map(([k, v]) => [encode(k), encode(String(v))]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(pair => pair.join("=")).join("&");
  const canonical = [method, url.pathname, canonicalQuery, keys.map(k => `${k}:${signed[k]}\n`).join(""), keys.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.appKey}`, day), config.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${hash(canonical)}`).digest("hex");
  return `${url.origin}${url.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function newLocation(namespace, owner, stage = false) {
  const config = b2Config();
  if (!config) return null;
  if (!["memory", "cabinet"].includes(namespace) || !owner) throw new Error("缺少存储归属");
  return { provider: "b2", bucket: config.bucket, key: `${namespace}/${hash(String(owner))}/${stage ? "staging" : "objects"}/${randomUUID()}` };
}

export function checkedLocation(location) {
  const config = b2Config();
  if (!config || location?.provider !== "b2" || location.bucket !== config.bucket || !/^(memory|cabinet)\/[0-9a-f]{64}\/(objects|staging)\/[0-9a-f-]{36}$/.test(location.key)) {
    throw Object.assign(new Error("文件存储定位不可用，未回退到其他存储"), { status: 503 });
  }
  return config;
}

async function send(config, method, key, options = {}) {
  const { headers = {}, query = {}, body } = options;
  return fetch(presign(config, method, key, { headers, query }), { method, headers, body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}), redirect: "error" });
}

// B2 的 GetObjectAcl 返回所在桶的 ACL，只需 readFiles，不要求 readBuckets。
// PUT 的 private 必须与桶 ACL 一致；签进请求后，公开桶会在写入前拒绝。
export async function requirePrivate(location, version) {
  const config = checkedLocation(location);
  const response = await send(config, "GET", location.key, { query: { acl: "", ...(version ? { versionId: version } : {}) } });
  const xml = await response.text();
  if (!response.ok || !/<(?:\w+:)?AccessControlPolicy[\s>]/.test(xml) || !/<(?:\w+:)?AccessControlList[\s>]/.test(xml) || !/<(?:\w+:)?Grant[\s>]/.test(xml) || !/<(?:\w+:)?Permission>\s*FULL_CONTROL\s*<\//.test(xml) || /<(?:\w+:)?URI[\s>]|AllUsers|AuthenticatedUsers|<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw Object.assign(new Error("无法确认 B2 桶为私有，请核查桶权限和应用密钥的 readFiles 权限"), { status: 503 });
  }
}

export async function b2Request(location, method, options = {}) {
  const config = checkedLocation(location);
  if (["GET", "HEAD"].includes(method)) await requirePrivate(location);
  if (method === "PUT") options = { ...options, headers: { ...options.headers, "x-amz-acl": "private" } };
  const response = await send(config, method, location.key, options);
  if (!["GET", "HEAD"].includes(method) && !response.ok) {
    throw Object.assign(new Error(`B2 ${method} 失败 (${response.status})`), { status: 502 });
  }
  return response;
}

export async function b2UploadURL(location) {
  const config = checkedLocation(location);
  return presign(config, "PUT", location.key, { headers: { "x-amz-acl": "private" } });
}

export async function b2Copy(source, destination, version) {
  const config = checkedLocation(source);
  await requirePrivate(source, version);
  const headers = { "x-amz-copy-source": `/${encode(config.bucket)}/${encodedPath(source.key)}${version ? `?versionId=${encode(version)}` : ""}` };
  const response = await b2Request(destination, "PUT", { headers });
  const xml = await response.text();
  if (/<(?:\w+:)?Error[\s>]/.test(xml) || !xml.includes("CopyObjectResult")) throw Object.assign(new Error("B2 复制未完成"), { status: 502 });
}
