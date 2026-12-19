/* ============================================================
   /site/<令牌>/<路径> → 记忆宝的离线网页通道

   vercel.json 把 /site/:path* 重写到这里，路径段原样交给
   memory-box 的 serveSiteFile。刻意用「路径段」而不是 ?p=
   查询串：文件名里出现 & + % 时，查询串会被再转义一次，
   路径段不会有这个问题。
   ============================================================ */

import { serveSiteFile } from "../../memory-box/api/[...route].js";

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end('{"error":"不支持的请求方法"}');
    return undefined;
  }
  const segments = [].concat(req.query?.file ?? []).map(String);
  const token = segments[0] || "";
  const target = segments.slice(1).join("/");
  return serveSiteFile(req, res, { token, p: target });
}

export const config = { maxDuration: 60 };
