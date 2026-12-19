/**
 * 维基百科取数：只做「取 + 洗」，不存任何内容。
 * 站点本身是静态页，正文由 Serverless 函数实时向 zh.wikipedia.org 请求。
 */

const UA = process.env.WIKI_UA || "LiangyuWiki/1.0 (https://qwwq-site.vercel.app; contact: site-owner)";
const TIMEOUT = 9000;

export const LANGS = ["zh", "en", "ja", "ko", "de", "fr", "es", "ru"];

export function normalizeLang(value) {
  const code = String(value || "").toLowerCase();
  return LANGS.includes(code) ? code : "zh";
}

async function api(lang, params) {
  const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  for (const [key, value] of Object.entries({ format: "json", formatversion: "2", ...params })) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    headers: { "User-Agent": UA, "Api-User-Agent": UA, "Accept-Language": lang },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!response.ok) throw Object.assign(new Error(`维基接口返回 ${response.status}`), { status: 502 });
  return response.json();
}

/* ------------------------------- HTML 清洗 ------------------------------- */

const FOREIGN_NS = /^(File|Image|Special|Help|Wikipedia|WP|Portal|Category|Talk|Template|Module|Draft|MediaWiki|Book|User|TimedText):/i;

/** 去掉脚本、内联样式、事件属性；站内样式统一由页面 CSS 接管 */
export function sanitize(raw) {
  return String(raw)
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, "")
    .replace(/\sstyle\s*=\s*"[^"]*"/gi, "")
    .replace(/\sstyle\s*=\s*'[^']*'/gi, "");
}

function absolute(href, lang) {
  if (href.startsWith("//")) return `https:${href}`;
  if (href.startsWith("/")) return `https://${lang}.wikipedia.org${href}`;
  if (href.startsWith("./")) return `https://${lang}.wikipedia.org/wiki/${href.slice(2)}`;
  return href;
}

const attr = value => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** 站内链接保持 /wiki/xxx（由 vercel.json 重写到阅读页），其它命名空间跳回维基原文 */
export function rewriteLinks(html, lang) {
  return html
    .replace(/href="([^"]*)"/g, (whole, raw) => {
      if (!raw || raw.startsWith("#")) return whole;
      const href = raw.replace(/&amp;/g, "&");

      if (href.startsWith("/wiki/")) {
        const path = href.slice(6);
        const [head] = path.split("#");
        return FOREIGN_NS.test(head)
          ? `href="${attr(`https://${lang}.wikipedia.org/wiki/${path}`)}"`
          : `href="${attr(`/wiki/${path}`)}"`;
      }

      if (href.startsWith("/w/index.php")) {
        const title = (href.match(/[?&]title=([^&]*)/) || [])[1];
        if (!title) return whole;
        let decoded = title.replace(/\+/g, " ");
        try { decoded = decodeURIComponent(decoded); } catch (e) {}
        return FOREIGN_NS.test(decoded)
          ? `href="${attr(`https://${lang}.wikipedia.org/wiki/${encodeURIComponent(decoded)}`)}"`
          : `href="${attr(`/wiki/${encodeURIComponent(decoded)}`)}"`;
      }

      if (/^(https?:|mailto:|tel:)/i.test(href)) return whole;
      if (href.startsWith("/") || href.startsWith("./")) return `href="${attr(absolute(href, lang))}"`;
      return whole;
    })
    .replace(/src="([^"]*)"/g, (whole, src) => {
      if (!src || src.startsWith("data:") || /^(https?:)/i.test(src)) return whole;
      if (src.startsWith("//")) return `src="https:${src}"`;
      if (src.startsWith("/")) return `src="https://${lang}.wikipedia.org${src}"`;
      return whole;
    })
    .replace(/srcset="([^"]*)"/g, (whole, set) => `srcset="${set.replace(/(^|,\s*)\/\//g, "$1https://")}"`);
}

export function sanitizeArticleHtml(raw, lang) {
  return rewriteLinks(sanitize(raw), lang);
}

function stripTags(html) {
  return String(html).replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
}

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** 搜索片段：只保留命中高亮，其它标签拍平 */
export function snippetToHtml(snippet) {
  const marked = String(snippet).replace(/<span class="searchmatch">([\s\S]*?)<\/span>/g, "\u0000$1\u0001");
  const plain = decodeEntities(stripTags(marked));
  return escapeHtml(plain).replace(/\u0000/g, "<mark>").replace(/\u0001/g, "</mark>");
}

/* --------------------------------- 对外 --------------------------------- */

export async function fetchArticle(lang, title) {
  const data = await api(lang, {
    action: "parse",
    page: title,
    prop: "text|revid|displaytitle",
    redirects: "1",
    disableeditsection: "1",
    disabletoc: "1",
    useskin: "vector",
    ...(lang === "zh" ? { variant: "zh-cn" } : {}),
  });
  if (!data.parse) {
    throw Object.assign(new Error(`找不到条目「${title}」`), { status: 404, notFound: true });
  }

  const clean = data.parse.title;
  const summary = await fetchSummary(lang, clean).catch(() => null);

  return {
    kind: "article",
    lang,
    title: clean,
    displayTitle: stripTags(data.parse.displaytitle || clean) || clean,
    description: summary?.description || "",
    extract: summary?.extract || "",
    revid: data.parse.revid || 0,
    html: sanitizeArticleHtml(data.parse.text, lang),
    sourceUrl: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(clean.replace(/ /g, "_"))}`,
  };
}

async function fetchSummary(lang, title) {
  const response = await fetch(
    `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}?redirect=true`,
    { headers: { "User-Agent": UA, "Accept-Language": lang }, signal: AbortSignal.timeout(TIMEOUT) },
  );
  if (!response.ok) return null;
  const data = await response.json();
  return { description: data.description || "", extract: data.extract || "" };
}

export async function fetchSearch(lang, query, limit = 20) {
  const data = await api(lang, {
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: String(limit),
    srprop: "snippet|wordcount|timestamp",
  });
  const rows = data.query?.search || [];
  return {
    kind: "search",
    lang,
    query,
    hits: rows.map(row => ({
      title: row.title,
      snippet: snippetToHtml(row.snippet || ""),
      wordcount: row.wordcount || 0,
      timestamp: row.timestamp || "",
    })),
  };
}

export async function fetchRandom(lang) {
  const data = await api(lang, { action: "query", list: "random", rnnamespace: "0", rnlimit: "1" });
  return data.query?.random?.[0]?.title || null;
}

export async function fetchSuggest(lang, query) {
  const data = await api(lang, { action: "opensearch", search: query, limit: "8", namespace: "0", redirects: "resolve" });
  return Array.isArray(data?.[1]) ? data[1] : [];
}
