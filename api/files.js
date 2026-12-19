import { Readable } from "node:stream";
import { b2Config, b2Request } from "../memory-box/lib/b2.mjs";
import { select, insert, remove, storageGet, storageHead, storageDelete } from "../memory-box/lib/supa.js";
import { issueUpload, uploadTicket, completeUpload } from "../memory-box/lib/uploads.mjs";
import { json, fail, readJSON, SUPABASE_URL, SERVICE_KEY } from "../memory-box/lib/http.js";
import { parseRange } from "../memory-box/lib/policy.js";

const MAX_FILE = 4 * 1024 * 1024;
const validName = name => typeof name === "string" && name.length > 0 && Buffer.byteLength(name) <= 512 && !/[\/\\\u0000-\u001f\u007f]/.test(name) && ![".", ".."].includes(name);

async function identity(req) {
  const authorization = String(req.headers.authorization || "");
  if (!/^Bearer \S+$/.test(authorization)) return null;
  // 只向部署配置的 Supabase 验证 JWT，不信任浏览器传来的 base/key/user_id。
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_KEY, Authorization: authorization }, redirect: "error" });
  if (!response.ok) return null;
  const user = await response.json();
  return /^[0-9a-f-]{36}$/i.test(user?.id || "") ? { id: user.id, authorization } : null;
}

async function legacyList(id) {
  const result = [];
  for (let offset = 0; ; offset += 1000) {
    const response = await fetch(`${SUPABASE_URL}/storage/v1/object/list/files`, {
      method: "POST", headers: { apikey: SERVICE_KEY, Authorization: id.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: `${id.id}/`, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }), redirect: "error"
    });
    if (!response.ok) throw Object.assign(new Error("旧文件列表读取失败"), { status: 502 });
    const rows = await response.json();
    result.push(...rows.filter(row => row?.id).map(row => ({ name: row.name, provider: "supabase", size: Number(row.metadata?.size) || 0, type: row.metadata?.mimetype || "", time: row.updated_at || row.created_at || "", readonly: true })));
    if (rows.length < 1000) return result;
  }
}

export default async function handler(req, res) {
  try {
    if (!SUPABASE_URL || !SERVICE_KEY) return fail(res, 503, "文件服务未配置");
    const id = await identity(req);
    if (!id) return fail(res, 401, "请先登录");
    const url = new URL(req.url, "http://localhost");
    const input = req.method === "POST" ? (await readJSON(req)) || {} : {};
    const action = url.searchParams.get("action") || "list";
    if (action === "config" && req.method === "GET") return json(res, { b2: !!b2Config() });
    const filter = `user_id=eq.${encodeURIComponent(id.id)}`;
    if (action === "list" && req.method === "GET") {
      const legacy = await legacyList(id);
      const rows = await select("cabinet_files", `${filter}&select=*&order=name.asc&limit=10000`);
      return json(res, [...legacy, ...(rows || []).map(row => ({ name: row.name, provider: "managed", size: Number(row.size), type: row.type, time: row.updated_at }))]);
    }
    const name = input.name || url.searchParams.get("name");
    if (!validName(name)) return fail(res, 400, "文件名无效");
    const recordFilter = `${filter}&name=eq.${encodeURIComponent(name)}`;
    if (action === "sign" && req.method === "POST") {
      if ((await select("cabinet_files", `${recordFilter}&select=name`))?.length || (await legacyList(id)).some(row => row.name === name)) return fail(res, 409, "已有同名文件，请改名");
      if (!Number.isSafeInteger(input.size) || input.size <= 0 || input.size > MAX_FILE) return fail(res, 413, "文件大小需在 1 字节至 4 MiB 之间");
      return json(res, await issueUpload(id.id, name, true, input.size, "cabinet"));
    }
    if (action === "commit" && req.method === "POST") {
      if ((await legacyList(id)).some(row => row.name === name)) return fail(res, 409, "旧文件同名，请改名");
      const ticket = await uploadTicket(input.ticket, id.id, name, true, "cabinet");
      await completeUpload(ticket, (size, storage) => insert("cabinet_files", { user_id: id.id, name, size, storage, type: "application/octet-stream" }), MAX_FILE);
      return json(res, {});
    }
    const provider = url.searchParams.get("provider");
    if (!["managed", "supabase"].includes(provider)) return fail(res, 400, "必须明确文件存储提供者");
    if (provider === "supabase" && req.method === "DELETE") return fail(res, 409, "旧文件受保护，不能删除");
    if (provider === "managed") {
      const row = (await select("cabinet_files", `${recordFilter}&select=*`))?.[0];
      if (!row || !["b2", "supabase"].includes(row.storage?.provider)) return fail(res, 404, "文件不存在");
      if (req.method === "DELETE") {
        await storageDelete([name], [row.storage]);
        await remove("cabinet_files", recordFilter);
        return json(res, {});
      }
      if (!["GET", "HEAD"].includes(req.method)) return fail(res, 405, "不支持的请求方法");
      const range = parseRange(req.headers.range, Number(row.size));
      if (range.status === 416) { res.setHeader("Content-Range", `bytes */${row.size}`); res.statusCode = 416; return res.end(); }
      const headers = range.status === 206 ? { Range: `bytes=${range.start}-${range.start + range.length - 1}` } : {};
      const upstream = req.method === "HEAD" ? await storageHead(name, row.storage) : await storageGet(name, headers.Range, row.storage);
      if (!upstream.ok) return fail(res, 502, "文件读取失败");
      if (req.method === "GET" && range.status === 206 && (upstream.status !== 206 || upstream.headers.get("content-range") !== `bytes ${range.start}-${range.start + range.length - 1}/${row.size}`)) {
        await upstream.body?.cancel();
        return fail(res, 502, "存储返回了不匹配的 Range 响应");
      }
      return await relay(req, res, upstream);
    }
    if (!["GET", "HEAD"].includes(req.method)) return fail(res, 405, "不支持的请求方法");
    const upstream = await fetch(`${SUPABASE_URL}/storage/v1/object/files/${id.id}/${encodeURIComponent(name)}`, {
      method: req.method, headers: { apikey: SERVICE_KEY, Authorization: id.authorization, ...(req.headers.range ? { Range: req.headers.range } : {}) }, redirect: "error"
    });
    return await relay(req, res, upstream);
  } catch (error) {
    return fail(res, error.status || 500, error.status ? error.message : "文件服务内部错误");
  }
}

async function relay(req, res, upstream) {
  res.statusCode = upstream.status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", "application/octet-stream");
  for (const name of ["content-length", "content-range", "accept-ranges", "etag"]) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (req.method === "HEAD" || !upstream.body) return res.end();
  await new Promise((resolve, reject) => {
    res.on("finish", resolve);
    res.on("error", reject);
    Readable.fromWeb(upstream.body).on("error", reject).pipe(res);
  });
}

export const config = { maxDuration: 60 };
