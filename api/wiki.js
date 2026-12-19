import { fetchArticle, fetchRandom, fetchSearch, fetchSuggest, normalizeLang } from "./_lib/wiki.js";

/** 维基阅读接口：GET /api/wiki?title=… | ?q=… | ?random=1 | ?suggest=…&lang=zh */

function send(res, status, body, cache) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (cache) res.setHeader("Cache-Control", cache);
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { error: "只支持 GET" });

  const url = new URL(req.url, "http://localhost");
  const lang = normalizeLang(url.searchParams.get("lang"));
  const query = (url.searchParams.get("q") || "").trim();
  const title = (url.searchParams.get("title") || "").trim();

  try {
    if (url.searchParams.has("random")) {
      const picked = await fetchRandom(lang);
      return picked ? send(res, 200, { title: picked }, "no-store") : send(res, 502, { error: "随机条目获取失败" });
    }

    if (url.searchParams.has("suggest")) {
      const titles = await fetchSuggest(lang, (url.searchParams.get("suggest") || "").trim());
      return send(res, 200, { titles }, "public, s-maxage=600");
    }

    if (query) {
      if (query.length > 200) return send(res, 400, { error: "关键词太长" });
      const result = await fetchSearch(lang, query);
      return send(res, 200, result, "public, s-maxage=300, stale-while-revalidate=3600");
    }

    if (!title) return send(res, 400, { error: "缺少 title 或 q 参数" });
    if (title.length > 300) return send(res, 400, { error: "条目名太长" });

    const article = await fetchArticle(lang, title);
    return send(res, 200, article, "public, s-maxage=3600, stale-while-revalidate=86400");
  } catch (error) {
    const status = error?.notFound ? 404 : error?.status || 502;
    return send(res, status, { error: error?.message || "取数失败" }, "no-store");
  }
}
