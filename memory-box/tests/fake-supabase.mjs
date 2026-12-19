/* ============================================================
   内存版“假 Supabase”
   - 供 tests/local-test.mjs 做接口自测
   - 供 scripts/dev-server.mjs 做纯本地预览（不连真数据库）
   只实现了本项目用到的 PostgREST 子集，别拿去当通用 mock。
   ============================================================ */

export const db = {};
export const objects = new Map();
let serial = 0;

const TABLES = [
  "mb_users", "mb_sessions", "mb_grants", "mb_acl", "mb_files", "mb_settings",
  "mb_reader", "mb_edit", "mb_meta", "mb_logs", "mb_chat", "mb_rooms", "mb_nick", "mb_read",
  "mb_prefs", "mb_secrets", "mb_uploads", "cabinet_files",
  "mb_wallet", "mb_checkin_log", "mb_suggestions"
];
const PRIMARY = {
  mb_uploads: "token", cabinet_files: null,
  mb_users: "name", mb_sessions: "token", mb_grants: "token", mb_acl: "path",
  mb_prefs: "name", mb_secrets: "name",
  mb_files: "path", mb_settings: "profile", mb_reader: "path", mb_edit: "path",
  mb_meta: "k", mb_logs: "id", mb_chat: "id", mb_rooms: "room", mb_nick: "profile", mb_read: null,
  mb_wallet: "name", mb_checkin_log: "id", mb_suggestions: "id"
};

function parseFilters(search) {
  const params = [];
  for (const [key, value] of search) {
    if (["select", "limit", "offset", "order"].includes(key)) continue;
    const dot = value.indexOf(".");
    params.push({ key, op: value.slice(0, dot), value: value.slice(dot + 1) });
  }
  return params;
}

function match(row, filters) {
  return filters.every(({ key, op, value }) => {
    const actual = row[key];
    if (op === "eq") return String(actual) === value;
    if (op === "neq") return String(actual) !== value;
    if (op === "gt") return Number(actual) > Number(value);
    if (op === "gte") return Number(actual) >= Number(value);
    if (op === "lt") return Number(actual) < Number(value);
    if (op === "lte") return Number(actual) <= Number(value);
    if (op === "like") {
      const pattern = new RegExp("^" + value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
      return pattern.test(String(actual ?? ""));
    }
    if (op === "in") {
      const list = value.replace(/^\(|\)$/g, "").split(",");
      return list.includes(String(actual));
    }
    throw new Error(`假数据库不支持的操作符 ${op}`);
  });
}

function sortRows(rows, order) {
  if (!order) return rows;
  const rules = order.split(",").map(part => {
    const [key, direction] = part.split(".");
    return { key, desc: direction === "desc" };
  });
  return [...rows].sort((a, b) => {
    for (const { key, desc } of rules) {
      if (a[key] === b[key]) continue;
      const result = a[key] > b[key] ? 1 : -1;
      return desc ? -result : result;
    }
    return 0;
  });
}

function restResponse(payload, { count, status = 200 } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (count !== undefined) headers["Content-Range"] = `0-0/${count}`;
  return new Response(payload === null ? null : JSON.stringify(payload), { status, headers });
}

async function handleRest(request, url) {
  const table = url.pathname.replace("/rest/v1/", "");
  if (!db[table]) return new Response("no table " + table, { status: 404 });
  const filters = parseFilters(url.searchParams);
  const order = url.searchParams.get("order");
  const limit = url.searchParams.get("limit");
  const offset = Number(url.searchParams.get("offset") || 0);
  const prefer = request.headers.get("prefer") || "";
  const method = request.method;

  if (method === "HEAD") {
    const total = db[table].filter(row => match(row, filters)).length;
    return restResponse(null, { count: total });
  }

  if (method === "GET") {
    let rows = sortRows(db[table].filter(row => match(row, filters)), order).slice(offset);
    if (limit) rows = rows.slice(0, Number(limit));
    return restResponse(rows);
  }

  if (method === "POST") {
    const body = JSON.parse(await request.text());
    const rows = Array.isArray(body) ? body : [body];
    const created = [];
    for (const row of rows) {
      const record = { ...row };
      if (["mb_logs", "mb_chat", "mb_checkin_log", "mb_suggestions"].includes(table) && !record.id) record.id = ++serial;
      if (table === "mb_chat" && !record.at) record.at = new Date().toISOString();
      if (table === "cabinet_files" && db[table].some(existing => existing.user_id === record.user_id && existing.name === record.name)) return new Response("duplicate", { status: 409 });
      const key = PRIMARY[table];
      if (key && db[table].some(existing => existing[key] === record[key])) {
        if (prefer.includes("merge-duplicates")) {
          const index = db[table].findIndex(existing => existing[key] === record[key]);
          db[table][index] = { ...db[table][index], ...record };
          created.push(db[table][index]);
          continue;
        }
        return new Response('{"message":"duplicate key value violates unique constraint","code":"23505"}', { status: 409 });
      }
      db[table].push(record);
      created.push(record);
    }
    return prefer.includes("return=minimal") ? restResponse(null, { status: 201 }) : restResponse(created, { status: 201 });
  }

  if (method === "PATCH") {
    const patch = JSON.parse(await request.text());
    const touched = [];
    for (const row of db[table]) {
      if (match(row, filters)) {
        Object.assign(row, patch);
        touched.push(row);
      }
    }
    return restResponse(touched);
  }

  if (method === "DELETE") {
    const keep = db[table].filter(row => !match(row, filters));
    db[table].length = 0;
    db[table].push(...keep);
    return restResponse(null, { status: 204 });
  }
  return new Response("method", { status: 405 });
}

async function handleStorage(request, url) {
  if (url.pathname.endsWith("/object/copy")) {
    const body = JSON.parse(await request.text());
    objects.set(body.destinationKey, objects.get(body.sourceKey));
    return new Response("{}", { status: 200 });
  }
  const key = decodeURIComponent(url.pathname.replace("/storage/v1/object/memory/", ""));
  if (request.method === "POST") {
    objects.set(key, Buffer.from(await request.arrayBuffer()));
    return new Response("{}", { status: 200 });
  }
  if (request.method === "DELETE") {
    const body = JSON.parse(await request.text());
    for (const prefix of body.prefixes || []) {
      for (const name of [...objects.keys()]) {
        if (name === prefix || name.startsWith(prefix + "/")) objects.delete(name);
      }
    }
    return new Response("{}", { status: 200 });
  }
  const buffer = objects.get(key);
  if (!buffer) return new Response("not found", { status: 400 });
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: { "content-length": String(buffer.length) } });
  }
  const range = request.headers.get("range");
  if (range) {
    const [, a, b] = /bytes=(\d+)-(\d*)/.exec(range) || [];
    const start = Number(a);
    const end = b === "" || b === undefined ? buffer.length - 1 : Number(b);
    const slice = buffer.subarray(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        "content-range": `bytes ${start}-${end}/${buffer.length}`,
        "content-length": String(slice.length)
      }
    });
  }
  return new Response(buffer, { status: 200, headers: { "content-length": String(buffer.length) } });
}

/** 覆盖 globalThis.fetch，把所有 Supabase 请求接进内存 */
export function installFakeSupabase() {
  for (const name of TABLES) db[name] = [];
  objects.clear();
  serial = 0;
  globalThis.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname.startsWith("/rest/v1/")) return handleRest(request, url);
    if (url.pathname.startsWith("/storage/v1/")) return handleStorage(request, url);
    throw new Error("假服务器不认识的地址 " + url.pathname);
  };
}
