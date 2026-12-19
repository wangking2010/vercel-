import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { createHmac, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { installFakeSupabase, db, objects } from "./fake-supabase.mjs";

Object.assign(process.env, { SUPABASE_URL: "https://fake.supabase.test", SUPABASE_SERVICE_ROLE_KEY: "fake-service", MB_ADMIN_PASSWORD: "test-password", MB_DIRECT_LOCAL: "0", MB_UPLOAD_DIRECT: "1", B2_ENDPOINT: "https://s3.us-east-005.backblazeb2.com", B2_REGION: "us-east-005", B2_BUCKET: "qwwq-files", B2_KEY_ID: "mock-id", B2_APP_KEY: "mock-secret" });
installFakeSupabase();
const supabaseFetch = globalThis.fetch;
const b2Objects = new Map();
const versions = new Map();
const cabinetLegacy = new Map();
const users = { alice: "11111111-1111-4111-8111-111111111111", bob: "22222222-2222-4222-8222-222222222222" };
let publicBucket = false;
let aclBody;
let aclDenied = false;
let headOverride;
let copyFailure = false;
let copyTruncate = false;
let replayOnCopy;
let bucketAclCalls = 0;
let clock = 0;
let checks = 0;
let b2Calls = 0;
function check(name, condition) { assert.ok(condition, name); checks++; console.log("通过：" + name); }

// 独立按 AWS SigV4 规则重建签名，验证 URL、方法、查询和签名头不可被篡改。
function validSignature(request, url) {
  const q = url.searchParams;
  const signature = q.get("X-Amz-Signature");
  const credential = (q.get("X-Amz-Credential") || "").split("/");
  if (credential[0] !== "mock-id") return false;
  const names = (q.get("X-Amz-SignedHeaders") || "").split(";");
  const encode = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const query = [...q].filter(([key]) => key !== "X-Amz-Signature").map(([k,v]) => [encode(k), encode(v)]).sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1).map(p => p.join("=")).join("&");
  const headers = names.map(name => `${name}:${name === "host" ? url.host : (request.headers.get(name) || "").trim().replace(/\s+/g, " ")}\n`).join("");
  const canonical = [request.method, url.pathname, query, headers, names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const hmac = (key, value) => createHmac("sha256", key).update(value).digest();
  const signing = credential.slice(1, 5).reduce((key, part) => hmac(key, part), Buffer.from("AWS4mock-secret"));
  const actual = createHmac("sha256", signing).update(["AWS4-HMAC-SHA256", q.get("X-Amz-Date"), credential.slice(1).join("/"), createHash("sha256").update(canonical).digest("hex")].join("\n")).digest("hex");
  return signature === actual;
}

globalThis.fetch = async (input, init = {}) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname === "s3.us-east-005.backblazeb2.com") {
    b2Calls++;
    if (!validSignature(request, url)) return new Response("SignatureDoesNotMatch", { status: 403 });
    const key = decodeURIComponent(url.pathname.slice("/qwwq-files/".length));
    if (url.searchParams.has("acl")) {
      if (!key) { bucketAclCalls++; return new Response("readBuckets denied", { status: 403 }); }
      if (aclDenied) return new Response("readFiles denied", { status: 403 });
      if (!b2Objects.has(key)) return new Response("not found", { status: 404 });
      return new Response(aclBody ?? `<AccessControlPolicy><AccessControlList>${publicBucket ? '<Grant><Grantee><URI>http://acs.amazonaws.com/groups/global/AllUsers</URI></Grantee><Permission>READ</Permission></Grant>' : '<Grant><Grantee><ID>owner</ID></Grantee><Permission>FULL_CONTROL</Permission></Grant>'}</AccessControlList></AccessControlPolicy>`);
    }
    if (request.method === "PUT") {
      if (publicBucket && request.headers.get("x-amz-acl") === "private") return new Response("ACL must match bucket", { status: 400 });
      const copy = request.headers.get("x-amz-copy-source");
      if (copy && copyFailure) return new Response("<Error><Code>InternalError</Code></Error>");
      let bytes;
      if (copy) {
        const source = new URL("https://mock" + copy);
        const sourceKey = decodeURIComponent(source.pathname.slice("/qwwq-files/".length));
        if (replayOnCopy) { const replay = replayOnCopy; replayOnCopy = undefined; await replay(); }
        bytes = source.searchParams.has("versionId") ? versions.get(sourceKey + ":" + source.searchParams.get("versionId")) : b2Objects.get(sourceKey)?.bytes;
        if (copyTruncate && bytes) bytes = bytes.subarray(0, 1);
        if (!bytes) return new Response("missing source", { status: 404 });
      } else bytes = Buffer.from(await request.arrayBuffer());
      const version = String(++clock);
      b2Objects.set(key, { bytes, version }); versions.set(key + ":" + version, bytes);
      return new Response(copy ? "<CopyObjectResult><ETag>mock</ETag></CopyObjectResult>" : "", { headers: { "x-amz-version-id": version } });
    }
    if (request.method === "DELETE") { b2Objects.delete(key); return new Response(null, { status: 204 }); }
    const object = b2Objects.get(key);
    if (!object) return new Response("not found", { status: 404 });
    const headers = { "content-length": String(object.bytes.length), "x-amz-version-id": object.version, "accept-ranges": "bytes" };
    if (request.method === "HEAD") return new Response(null, headOverride || { headers });
    const range = request.headers.get("range");
    if (range) {
      const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(range) || [];
      const bytes = object.bytes.subarray(Number(a), Number(b)+1);
      return new Response(bytes, { status: 206, headers: { ...headers, "content-length": String(bytes.length), "content-range": `bytes ${a}-${b}/${object.bytes.length}` } });
    }
    return new Response(object.bytes, { headers });
  }
  if (url.pathname === "/auth/v1/user") {
    const token = request.headers.get("authorization")?.replace("Bearer ", "");
    return users[token] ? Response.json({ id: users[token] }) : new Response("invalid", { status: 401 });
  }
  if (url.pathname === "/storage/v1/object/list/files") {
    const body = await request.json();
    return Response.json([...cabinetLegacy].filter(([key]) => key.startsWith(body.prefix)).map(([key, bytes]) => ({ id: key, name: key.slice(body.prefix.length), metadata: { size: bytes.length } })).slice(body.offset || 0, (body.offset || 0) + body.limit));
  }
  if (url.pathname.startsWith("/storage/v1/object/files/")) {
    const key = decodeURIComponent(url.pathname.replace("/storage/v1/object/files/", ""));
    const bytes = cabinetLegacy.get(key);
    return bytes ? new Response(bytes) : new Response("missing", { status: 404 });
  }
  return supabaseFetch(request);
};

const { default: memory } = await import("../api/[...route].js");
const { default: cabinet } = await import("../../api/files.js");
const { requirePrivate, b2Config, presign, newLocation } = await import("../lib/b2.mjs");
const { storageSignedUpload, storagePut, storageGet, storageDelete } = await import("../lib/supa.js");
const { issueUpload, uploadTicket, completeUpload } = await import("../lib/uploads.mjs");
async function call(handler, method, path, token, body, headers = {}) {
  const chunks = [];
  const res = new Writable({ write(chunk, _, done) { chunks.push(Buffer.from(chunk)); done(); } });
  res.statusCode = 200; res.headers = {}; res.setHeader = (k,v) => { res.headers[k.toLowerCase()] = v; };
  const url = new URL(path, "http://site.test");
  // 模拟 Vercel 真实运行时：不填充 query.route，路由只能从 URL 路径解析
  await handler({ method, url: url.pathname+url.search, query: {}, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) }, res);
  res.bytes = Buffer.concat(chunks); try { res.data = JSON.parse(res.bytes); } catch { res.data = res.bytes.toString(); }
  return res;
}
const mb = (method, path, token, body, headers) => call(memory, method, "/api/mb/"+path, token, body, headers);
const cab = (method, action, token, body, headers) => call(cabinet, method, "/api/files?action="+action, token, body, headers);

const probe = newLocation("memory", "test-private");
await storagePut("probe", Buffer.from("probe"), undefined, probe);
publicBucket = true;
await assert.rejects(requirePrivate(probe), /私有/); checks++;
const publicSigned = await storageSignedUpload("probe", 600, newLocation("memory", "test-public"));
check("公开桶在直传写入前拒绝 private ACL", (await fetch(publicSigned.upload, { method: "PUT", headers: publicSigned.headers, body: "hello" })).status === 400);
await assert.rejects(storagePut("probe", Buffer.from("blocked"), undefined, probe), /失败/); checks++;
publicBucket = false;
aclDenied = true;
await assert.rejects(requirePrivate(probe), /readFiles/); checks++;
aclDenied = false;
for (const xml of ["<AccessControlPolicy/>", "<AccessControlPolicy><AccessControlList/></AccessControlPolicy>", '<AccessControlPolicy><AccessControlList><Grant><Grantee><URI>public</URI></Grantee><Permission>FULL_CONTROL</Permission></Grant></AccessControlList></AccessControlPolicy>']) {
  aclBody = xml;
  await assert.rejects(requirePrivate(probe), /私有/); checks++;
}
aclBody = undefined;
await requirePrivate(probe);
check("受限 key 不调用 GetBucketAcl 或列举桶", bucketAclCalls === 0);
await mb("GET", "session");
for (const name of ["alice", "bob"]) await mb("POST", "register", "", { name, password: "123456" });
const alice = (await mb("POST", "login", "", { name: "alice", password: "123456" })).data;
const bob = (await mb("POST", "login", "", { name: "bob", password: "123456" })).data;
let response = await mb("POST", "upload/sign", "", { path: "/users/alice/a.txt", create: true, size: 5 });
check("匿名签名被拒", response.statusCode === 401);
const before = b2Calls;
response = await mb("POST", "upload/sign", alice.token, { path: "/users/bob/a.txt", create: true, size: 5 });
check("跨用户路径无法签名且不访问 B2", response.statusCode === 403 && before === b2Calls);
// 验证默认中转和显式直传两种部署，不能把代理票据当成 B2 地址。
delete process.env.MB_UPLOAD_DIRECT;
const proxyPath = '/users/alice/preview.html';
const proxy = (await mb('POST', 'upload/sign', alice.token, { path: proxyPath, create: true, size: 5 })).data;
check('默认经站内中转', proxy.upload === '/api/mb/upload/proxy?ticket=' + proxy.ticket);
const putProxy = await call(memory, 'PUT', proxy.upload, '', Buffer.from('hello'));
check('中转写入 B2', putProxy.statusCode === 200);
check('中转提交', (await mb('POST', 'upload/commit', alice.token, { path: proxyPath, create: true, ticket: proxy.ticket })).statusCode === 200);
check('中转文件回读', (await mb('GET', 'file?path=' + encodeURIComponent(proxyPath), alice.token)).data === 'hello');
process.env.MB_UPLOAD_DIRECT = '1';
let signed = (await mb("POST", "upload/sign", alice.token, { path: "/users/alice/a.txt", create: true, size: 5 })).data;
check("签名限定用户哈希与暂存对象，不包含应用密钥", signed.upload.includes("/memory/") && signed.upload.includes("/staging/") && !signed.upload.includes("mock-secret"));
let tampered = new URL(signed.upload); tampered.pathname = tampered.pathname.replace("/staging/", "/objects/");
check("改动签名对象名无效", (await fetch(tampered, { method: "PUT", headers: signed.headers, body: "hello" })).status === 403);
check("PUT 签名不能改成 GET", (await fetch(signed.upload)).status === 403);
check("直传返回 CORS 所需私有头且不含 Supabase x-upsert", signed.headers["x-amz-acl"] === "private" && !Object.hasOwn(signed.headers, "x-upsert"));
check("移除或篡改 private 签名头被拒", (await fetch(signed.upload, { method: "PUT", body: "hello" })).status === 403 && (await fetch(signed.upload, { method: "PUT", headers: { "x-amz-acl": "public-read" }, body: "hello" })).status === 403);
await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "hello" });
response = await mb("POST", "upload/commit", bob.token, { path: "/users/bob/a.txt", create: true, ticket: signed.ticket });
check("其他用户不能盗用提交凭证", response.statusCode === 403);
response = await mb("POST", "upload/commit", alice.token, { path: "/users/alice/a.txt", create: true, ticket: signed.ticket });
check("B2 上传提交成功", response.statusCode === 200);
const originalRow = db.mb_files.find(row => row.path === "/users/alice/a.txt");
check("元数据保存明确 B2 定位且不指向暂存对象", originalRow.storage.provider === "b2" && originalRow.storage.key.includes("/objects/"));
await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "evil!" });
response = await mb("GET", "file?path=/users/alice/a.txt", alice.token);
check("重放旧 PUT 签名不覆盖已提交文件", response.data === "hello");
response = await mb("GET", "file?path=/users/alice/a.txt", bob.token);
check("他人不能下载", response.statusCode === 403);
response = await mb("GET", "file?path=/users/alice/a.txt", alice.token, undefined, { range: "bytes=-2" });
check("后缀 Range 返回正确 206 和 Content-Range", response.statusCode === 206 && response.data === "lo" && response.headers["content-range"] === "bytes 3-4/5");
response = await mb("HEAD", "file?path=/users/alice/a.txt", alice.token);
check("HEAD 无正文并返回大小", response.bytes.length === 0 && response.headers["content-length"] === "5");
response = await mb("GET", "file?path=/users/alice/a.txt", alice.token, undefined, { range: "bytes=99-" });
check("越界 Range 返回 416", response.statusCode === 416);
response = await mb("PUT", "file?path=/users/alice/a.txt", alice.token, Buffer.from("world"));
check("服务端修改新 B2 文件", response.statusCode === 200 && (await mb("GET", "file?path=/users/alice/a.txt", alice.token)).data === "world");
response = await mb("POST", "transfers", alice.token, { kind: "share", peer: "group", path: "/users/alice/a.txt", nonce: "1".repeat(32) });
check("附件分享通过 B2 服务端复制", response.data.done === true && db.mb_files.some(row => row.path.startsWith("/.memory-chat/files/") && row.storage.provider === "b2"));
response = await mb("POST", "move", alice.token, { path: "/users/alice/a.txt", to: "/users/alice/moved.txt" });
check("重命名只变更索引定位", response.statusCode === 200 && (await mb("GET", "file?path=/users/alice/moved.txt", alice.token)).data === "world");
const deletedKey = db.mb_files.find(row => row.path === "/users/alice/moved.txt").storage.key;
response = await mb("POST", "delete", alice.token, { path: "/users/alice/moved.txt" });
check("删除仅删除选定 B2 对象", response.statusCode === 200 && !b2Objects.has(deletedKey));

objects.set("users/alice/old.txt", Buffer.from("legacy"));
db.mb_files.push({ path: "/users/alice/old.txt", parent: "/users/alice", name: "old.txt", is_dir: false, size: 6, mtime: new Date().toISOString() });
check("旧索引读取原 Supabase 对象", (await mb("GET", "file?path=/users/alice/old.txt", alice.token)).data === "legacy");
for (const action of ["delete", "move"]) check("旧文件禁止" + action, (await mb("POST", action, alice.token, { path: "/users/alice/old.txt", to: "/users/alice/old2.txt" })).statusCode >= 400);
check("旧文件禁止覆盖", (await mb("PUT", "file?path=/users/alice/old.txt", alice.token, Buffer.from("bad"))).statusCode >= 400);
check("旧对象和旧索引均保留", objects.get("users/alice/old.txt").toString() === "legacy" && db.mb_files.some(row => row.path === "/users/alice/old.txt"));
signed = (await mb("POST", "upload/sign", alice.token, { path: "/users/alice/size.txt", create: true, size: 5 })).data;
await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "oversized" });
check("提交按真实 HEAD 大小拒绝虚报", (await mb("POST", "upload/commit", alice.token, { path: "/users/alice/size.txt", create: true, ticket: signed.ticket })).statusCode === 413);

cabinetLegacy.set(users.alice + "/old", Buffer.from("legacy-cabinet"));
check("文件柜匿名被拒", (await cab("GET", "list", "")).statusCode === 401);
check("文件柜伪造 JWT 被拒", (await cab("GET", "list", "fake")).statusCode === 401);
check("文件柜拒绝穿越名称", (await cab("POST", "sign", "alice", { name: "../bob/a", size: 5 })).statusCode === 400);
signed = (await cab("POST", "sign", "alice", { name: "new", size: 5, user_id: users.bob, key: "cabinet/bob" })).data;
await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "hello" });
check("文件柜跨用户提交被拒", (await cab("POST", "commit", "bob", { name: "new", ticket: signed.ticket })).statusCode === 403);
check("文件柜提交新文件", (await cab("POST", "commit", "alice", { name: "new", ticket: signed.ticket })).statusCode === 200);
check("文件柜双存储列表保留旧文件", (await cab("GET", "list", "alice")).data.length === 2);
check("文件柜其他用户看不到文件", (await cab("GET", "file&provider=managed&name=new", "bob")).statusCode === 404);
check("文件柜新文件下载", (await cab("GET", "file&provider=managed&name=new", "alice")).data === "hello");
response = await cab("GET", "file&provider=managed&name=new", "alice", undefined, { range: "bytes=1-3" });
check("文件柜 Range 预览", response.statusCode === 206 && response.data === "ell");
check("文件柜读取旧文件", (await cab("GET", "file&provider=supabase&name=old", "alice")).data === "legacy-cabinet");
check("文件柜旧文件禁止删除", (await cab("DELETE", "file&provider=supabase&name=old", "alice")).statusCode === 409);
check("缺少提供者不能误删同名文件", (await cab("DELETE", "file&name=new", "alice")).statusCode === 400);
check("文件柜不能新建旧文件同名对象", (await cab("POST", "sign", "alice", { name: "old", size: 5 })).statusCode === 409);
response = await cab("HEAD", "file&provider=managed&name=new", "alice");
check("文件柜 HEAD 无正文且返回真实大小", response.statusCode === 200 && response.bytes.length === 0 && response.headers["content-length"] === "5");
check("文件柜新文件删除", (await cab("DELETE", "file&provider=managed&name=new", "alice")).statusCode === 200);
const chineseKey = Buffer.from("中".repeat(40) + ".abcdefghij").toString("hex");
signed = (await cab("POST", "sign", "alice", { name: chineseKey, size: 5 })).data;
check("兼容原文件柜 40 字中文名称的十六进制 key", chineseKey.length > 255 && !!signed.upload);
await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "hello" });
check("原文件柜长编码名称可提交及读取", (await cab("POST", "commit", "alice", { name: chineseKey, ticket: signed.ticket })).statusCode === 200 && (await cab("GET", "file&provider=managed&name=" + chineseKey, "alice")).data === "hello");

// HEAD 校验、失败提交与并发均走服务端完整流程，不访问任何真实服务。
async function pending(name) {
  const owner = db.mb_users.find(row => row.name === "alice").profile;
  const signed = await issueUpload(owner, name, true, 5);
  assert.equal((await fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "hello" })).status, 200);
  return { signed, ticket: await uploadTicket(signed.ticket, owner, name, true) };
}
for (const [name, override, status] of [
  ["head-missing", { status: 200, headers: { "x-amz-version-id": "1" } }, 413],
  ["head-negative", { status: 200, headers: { "content-length": "-5", "x-amz-version-id": "1" } }, 413],
  ["head-partial", { status: 206, headers: { "content-length": "5", "x-amz-version-id": "1" } }, 400],
  ["head-range", { status: 200, headers: { "content-length": "5", "content-range": "bytes 0-4/6", "x-amz-version-id": "1" } }, 400],
  ["head-version", { status: 200, headers: { "content-length": "5" } }, 502],
  ["head-null-version", { status: 200, headers: { "content-length": "5", "x-amz-version-id": "null" } }, 502]
]) {
  const { ticket } = await pending(name);
  headOverride = override;
  let registered = false;
  await assert.rejects(completeUpload(ticket, () => { registered = true; }, 100), error => error.status === status);
  headOverride = undefined;
  check(name + " 拒绝且不登记", !registered && ticket.state === "pending");
}
for (const mode of ["error", "truncated"]) {
  const { ticket } = await pending("copy-" + mode);
  copyFailure = mode === "error"; copyTruncate = mode === "truncated";
  let registered = false;
  await assert.rejects(completeUpload(ticket, () => { registered = true; }, 100), error => error.status === 502);
  copyFailure = false; copyTruncate = false;
  check("复制 " + mode + " 不登记且凭证不能重用", !registered && db.mb_uploads.find(row => row.token === ticket.token).state === "committing");
}
{
  const { ticket, signed } = await pending("race-version");
  replayOnCopy = () => fetch(signed.upload, { method: "PUT", headers: signed.headers, body: "malicious-longer" });
  let stored;
  await completeUpload(ticket, (_, storage) => { stored = storage; }, 100);
  check("HEAD 与复制间重放仍复制已校验版本", b2Objects.get(stored.key).bytes.toString() === "hello");
}
{
  const { ticket } = await pending("race-commit");
  let registrations = 0;
  const results = await Promise.allSettled([completeUpload(ticket, () => { registrations++; }, 100), completeUpload(ticket, () => { registrations++; }, 100)]);
  check("同一凭证并发只登记一次", registrations === 1 && results.filter(r => r.status === "fulfilled").length === 1);
}
{
  const { ticket } = await pending("expired");
  for (const until of [new Date(0).toISOString(), "invalid-date"]) {
    db.mb_uploads.find(row => row.token === ticket.token).until = until;
    await assert.rejects(uploadTicket(ticket.token, ticket.owner, ticket.path, true), error => error.status === 403); checks++;
  }
  await assert.rejects(uploadTicket(ticket.token, ticket.owner, ticket.path, true, "cabinet"), error => error.status === 403); checks++;
}
publicBucket = true;
await assert.rejects(storageGet("probe", undefined, probe), error => error.status === 503);
check("桶改公开后立即拒绝 B2 读取且旧 Supabase 仍可读", (await mb("GET", "file?path=/users/alice/old.txt", alice.token)).data === "legacy");
publicBucket = false;
response = await mb("POST", "transfers", alice.token, { kind: "share", peer: "group", path: "/users/alice/old.txt", nonce: "2".repeat(32) });
check("旧 Supabase 附件流式复制到新 B2 且保留原件", response.data.done === true && objects.get("users/alice/old.txt").toString() === "legacy");
check("整个受限 key 流程从未请求桶级 ACL", bucketAclCalls === 0);

// 执行现有前端上传函数，确认服务端 headers/ticket 接口兼容；不是浏览器 CORS 联调。
const frontendSigned = await issueUpload(users.alice, "frontend", true, 5, "cabinet");
const frontendCalls = [];
const frontendFetch = async (url, options = {}) => {
  frontendCalls.push({ url, options });
  if (url === "/api/files?action=sign") return Response.json(frontendSigned);
  if (url === "/api/files?action=commit") return Response.json({});
  return fetch(url, options);
};
const cloudSource = await readFile(new URL("../../assets/cloud.js", import.meta.url), "utf8");
const context = vm.createContext({ window: { CLOUD_CONFIG: { url: "https://fake.supabase.test", anonKey: "mock-anon" } }, localStorage: { getItem: () => JSON.stringify({ access_token: "alice", expires_at: Date.now() + 3600000, user: { id: users.alice } }) }, fetch: frontendFetch, URL });
vm.runInContext(cloudSource, context);
const frontendFile = new Blob(["hello"], { type: "text/plain" });
await context.window.Cloud.fileUpload(frontendFile, "frontend");
check("文件柜前端透传 B2 私有头和提交 ticket，不向 B2 发送登录凭据", frontendCalls[1].options.headers["x-amz-acl"] === "private" && !frontendCalls[1].options.headers.Authorization && JSON.parse(frontendCalls[2].options.body).ticket === frontendSigned.ticket);
const bundle = await readFile(new URL("../../memory/assets/app-IE7BEFOB.js", import.meta.url), "utf8");
const uploadFunction = bundle.match(/async function Sa\(e,t\)\{.*?\}(?=n\("upload"\))/s)?.[0];
assert.ok(uploadFunction, "记忆宝直传函数必须存在");
frontendCalls.length = 0;
const memoryCalls = [];
const memoryContext = vm.createContext({ fetch: frontendFetch, v: async (url, input) => { memoryCalls.push({ url, input }); return url.endsWith("/sign") ? frontendSigned : {}; } });
vm.runInContext(uploadFunction, memoryContext);
await memoryContext.Sa(frontendFile, "/users/alice/frontend.txt");
check("记忆宝前端透传私有头且提交正确 ticket", frontendCalls[0].options.headers["x-amz-acl"] === "private" && memoryCalls[1].input.ticket === frontendSigned.ticket);
const storageSql = await readFile(new URL("../../supabase/files-storage.sql", import.meta.url), "utf8");
check("旧文件柜 SQL 保留本人读取并关闭客户端直写删除", /create policy "files_read_own"/.test(storageSql) && !/create policy "files_(insert|update|delete)_own"/.test(storageSql));

const config = b2Config();
for (const invalid of [{ ...probe, bucket: "other-bucket" }, { ...probe, key: "memory/../../private" }, { ...probe, provider: "unknown" }]) {
  const before = b2Calls;
  await assert.rejects(storageGet("probe", undefined, invalid), error => error.status === 503);
  check("非法存储定位拒绝且不请求 B2", before === b2Calls);
}
await storageDelete(["users/alice/old.txt"], [null]);
check("底层删除也保留无定位旧 Supabase 对象", objects.get("users/alice/old.txt").toString() === "legacy");
process.env.B2_ENDPOINT = "not-a-url";
assert.throws(b2Config, error => error.status === 503); checks++;
process.env.B2_ENDPOINT = config.endpoint;
const encoded = presign(config, "PUT", "中文/a b+%.txt");
check("SigV4 特殊字符编码", validSignature(new Request(encoded, { method: "PUT" }), new URL(encoded)));
for (const name of ["B2_ENDPOINT", "B2_REGION", "B2_BUCKET", "B2_KEY_ID", "B2_APP_KEY"]) delete process.env[name];
check("无 B2 配置继续读取旧文件", (await mb("GET", "file?path=/users/alice/old.txt", alice.token)).data === "legacy");
check("无 B2 配置新写入 Supabase", (await mb("PUT", "file?path=/users/alice/fallback.txt&create=1", alice.token, Buffer.from("fallback"))).statusCode === 200 && db.mb_files.find(row => row.path === "/users/alice/fallback.txt").storage.provider === "supabase");
check("B2 对象缺配置不能误回退同名 Supabase", (await mb("GET", "file?path="+encodeURIComponent(db.mb_files.find(row => row.storage?.provider === "b2")?.path), alice.token)).statusCode >= 400);
process.env.B2_BUCKET = "partial";
check("部分 B2 配置阻止静默切换", (await mb("PUT", "file?path=/users/alice/partial&create=1", alice.token, Buffer.from("x"))).statusCode === 503);
console.log(`B2 专项共通过 ${checks} 项检查（全程本地 mock）。`);
