/* ============================================================
   基础 HTTP / 环境工具
   ============================================================ */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";

export const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
export const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
export const BUCKET = process.env.MB_BUCKET || "memory";
export const ADMIN_PASSWORD = process.env.MB_ADMIN_PASSWORD || "zzhdzj";
// Vercel 云函数请求体硬上限（免费版 4.5 MB）
export const BODY_LIMIT = 4.5 * 1024 * 1024;

export function json(res, data, status = 200) {
  const text = JSON.stringify(data === undefined ? {} : data);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(text);
}

export function fail(res, status, message) {
  json(res, { error: message }, status);
}

/** 读原始请求体（二进制安全），超过 limit 抛错 */
export async function readBody(req, limit = BODY_LIMIT) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    const text = JSON.stringify(req.body);
    return Buffer.from(text);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("请求体超过大小上限");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJSON(req, limit = 1024 * 1024) {
  const buffer = await readBody(req, limit);
  if (!buffer.length) return null;
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch (_) {
    return null;
  }
}

/** 把上游响应（可能是 ReadableStream）转发给客户端 */
export async function pipeUpstream(res, upstream, headers = {}) {
  res.statusCode = upstream.status;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
  return new Promise(resolve => res.on("close", resolve));
}

export function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}
