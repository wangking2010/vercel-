/* ============================================================
   镇中记忆宝 · 服务器版 API
   一条 catch-all 路由，路径与固件固化的 /api/* 完全一致，
   因此 public/ 里的前端一行都不用改。
   ============================================================ */

import { json, fail, readBody, readJSON, pipeUpstream, sha256, BODY_LIMIT, SUPABASE_URL, SERVICE_KEY } from "../lib/http.js";
import { select, insert, update, remove, count, storageGet, storageHead, storageSignedUpload, storagePut, storageDelete } from "../lib/supa.js";
import { ACTION, pathValid, pathWithin, pathAllowed, fileAllowed, parseRange, mime, nameOf, parentOf, joinPath, lowerPath } from "../lib/policy.js";
import * as auth from "../lib/auth.js";
import * as acl from "../lib/acl.js";
import * as files from "../lib/files.js";
import * as chat from "../lib/chat.js";
import sbsession from "../lib/sbsession.js";
import * as logs from "../lib/logs.js";
import * as secrets from "../lib/secrets.js";
import * as extauth from "../lib/extauth.js";
import { SECTIONS as SITE_SECTIONS, CHANGELOG as SITE_CHANGELOG, LINKS as SITE_LINKS } from "../content/site.js";
import { issueUpload, uploadTicket, completeUpload } from "../lib/uploads.mjs";
import { b2Config } from "../lib/b2.mjs";

const ANNOUNCEMENT = "/users/admin/announcement.md";
const QUOTA = Number(process.env.MB_QUOTA_BYTES || 1024 * 1024 * 1024);
// 单个文件上限（直传）。Supabase 免费版单文件上限 50 MB，付费版可自行调大
const MAX_UPLOAD = Number(process.env.MB_MAX_UPLOAD_BYTES || 100 * 1024 * 1024);
// 本地预览没有真实 Storage，直传改写成本机的 /api/upload/local
const LOCAL_DIRECT = process.env.MB_DIRECT_LOCAL === "1";
const localTickets = new Map();

/* ---------------- 小工具 ---------------- */

const text = (object, key) => (typeof object?.[key] === "string" ? object[key] : "");
const flag = (object, key) => object?.[key] === true;
const num = (object, key) => (Number.isFinite(Number(object?.[key])) ? Number(object[key]) : 0);
const nonce32 = value => /^[0-9a-f]{32}$/i.test(String(value || ""));

/** 302 跳转（OAuth 回调用） */
function redirect(res, location) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
  res.end();
}

async function meta(key, fallback) {
  const rows = await select("mb_meta", `k=eq.${encodeURIComponent(key)}&select=v`);
  if (!rows?.[0]) return fallback;
  return rows[0].v ?? fallback;
}

async function setMeta(key, value) {
  await insert("mb_meta", { k: key, v: value }, { prefer: "resolution=merge-duplicates,return=minimal" });
}

/* ---------------- 引导页文案（管理员可在线修改） ---------------- */

const clipText = (value, max = 6000) => (typeof value === "string" ? value.slice(0, max).trim() : "");

function cleanSections(list) {
  if (!Array.isArray(list)) return null;
  const out = list.slice(0, 16).map((raw, index) => {
    const paragraphs = Array.isArray(raw?.paragraphs)
      ? raw.paragraphs.slice(0, 20).map(p => clipText(p)).filter(Boolean)
      : [];
    const faq = Array.isArray(raw?.faq)
      ? raw.faq.slice(0, 20)
          .map(item => ({ q: clipText(item?.q, 200), a: clipText(item?.a) }))
          .filter(item => item.q)
      : [];
    return {
      id: clipText(raw?.id, 40) || `sec${index}`,
      title: clipText(raw?.title, 40) || "未命名分区",
      en: clipText(raw?.en, 40),
      lead: clipText(raw?.lead, 200),
      paragraphs,
      faq
    };
  }).filter(item => item.title && (item.paragraphs.length || item.faq.length));
  return out.length ? out : null;
}

async function sitePayload() {
  const stored = (await meta("site", null)) || {};
  const sections = Array.isArray(stored.sections) && stored.sections.length ? stored.sections : SITE_SECTIONS;
  const extra = Array.isArray(stored.changelog) ? stored.changelog : [];
  const changelog = [...SITE_CHANGELOG, ...extra].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return { sections, changelog, updatedAt: stored.updatedAt || "" };
}

/* ---------------- 友情链接（全局共享：用户可加不可删，管理员可改） ---------------- */

function cleanLink(raw) {
  const url = clipText(raw?.url, 400);
  const isLocalGame = url === "/games/cav2/index.html";
  if (!isLocalGame && !/^https?:\/\//i.test(url)) return null;
  let fallback = "卡牌冒险者·续";
  if (!isLocalGame) {
    try { fallback = new URL(url).hostname; } catch { return null; }
  }
  return {
    name: clipText(raw?.name, 40) || fallback,
    url,
    desc: clipText(raw?.desc, 120),
    by: clipText(raw?.by, 24)
  };
}

// 新清单使用独立键，替换展示内容但保留旧清单数据。
async function linksPayload() {
  const stored = await meta("linksV2", null);
  const links = Array.isArray(stored) ? stored : SITE_LINKS;
  return { links, updatedAt: (await meta("linksV2UpdatedAt", "")) || "" };
}

async function saveLinks(list, actor) {
  const links = list.slice(0, 200).map(cleanLink).filter(Boolean);
  await setMeta("linksV2", links);
  await setMeta("linksV2UpdatedAt", new Date().toISOString());
  await logs.log("links-edit", actor);
  return links;
}

async function flags() {
  return {
    readonly: !!(await meta("readonly", false)),
    media: (await meta("media", true)) !== false,
    registration: (await meta("registration", true)) !== false,
    ceiling: Number(await meta("ceilingKiBps", 1536)) || 1536
  };
}

/* ---------------- yjy币账本（签到 / 益智 / 建议） ---------------- */

const CN_OFFSET = 8 * 60 * 60 * 1000;
const cnDay = () => new Date(Date.now() + CN_OFFSET).toISOString().slice(0, 10);
const dayBefore = day => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** 按北京时间算 ISO 周，用于「每周一次建议奖励」 */
function cnWeek(day) {
  const d = new Date(`${day}T00:00:00Z`);
  const mondayOffset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - mondayOffset + 3); // 周四定年
  const year = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
  const week = 1 + Math.round((d - firstThursday) / (7 * 86400000));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** 每天一道固定的小题：数列下一项。答案只留在服务端。 */
function dailyPuzzle(day) {
  const seed = parseInt(sha256(`puzzle:${day}`).slice(0, 8), 16) || 0;
  const a = 2 + (seed % 9);
  const delta = 2 + ((seed >> 3) % 7);
  const type = seed % 4;
  if (type === 0) {
    return { title: "等差数列：下一项是多少？", seq: [a, a + delta, a + 2 * delta, a + 3 * delta], answer: a + 4 * delta };
  }
  if (type === 1) {
    return { title: "等比翻倍：下一项是多少？", seq: [a, a * 2, a * 4, a * 8], answer: a * 16 };
  }
  if (type === 2) {
    const x = a, y = a + delta;
    return { title: "前两项相加得后一项：下一项是多少？", seq: [x, y, x + y, x + 2 * y], answer: 2 * x + 3 * y };
  }
  const n = 4 + ((seed >> 5) % 6);
  return { title: "平方数列：下一项是多少？", seq: [n * n, (n + 1) ** 2, (n + 2) ** 2, (n + 3) ** 2], answer: (n + 4) ** 2 };
}

/**
 * yjy币账本存在现成的 mb_meta 表里（k=主键, v=jsonb），不依赖任何新表。
 * 每个账号一个 key：yjy:wallet:<profile>，value 里同时装钱袋、流水、建议。
 * 这样忘记 Supabase 账号、没法跑 schema.sql 也能照常签到。
 */
const walletKey = profile => `yjy:wallet:${profile}`;
const emptyWallet = profile => ({
  balance: 5,
  streak: 0,
  last_day: "",
  bonus_day: "",
  suggestion_week: "",
  logs: [],
  suggestions: [],
  updated_at: new Date().toISOString()
});

async function walletRow(id) {
  const saved = await meta(walletKey(id.profile), null);
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    // 老数据可能是纯钱袋、没有 logs/suggestions 字段，补齐
    return {
      ...emptyWallet(id.profile),
      ...saved,
      logs: Array.isArray(saved.logs) ? saved.logs : [],
      suggestions: Array.isArray(saved.suggestions) ? saved.suggestions : []
    };
  }
  const fresh = emptyWallet(id.profile);
  await setMeta(walletKey(id.profile), fresh);
  return fresh;
}

async function saveWallet(profile, wallet) {
  await setMeta(walletKey(profile), { ...wallet, updated_at: new Date().toISOString() });
}

function checkinPayload(id, wallet, extra = {}) {
  const day = cnDay();
  const { answer: _answer, ...puzzle } = dailyPuzzle(day);
  return {
    name: id.name,
    coin: "yjy币",
    balance: Number(wallet.balance) || 0,
    streak: Number(wallet.streak) || 0,
    lastDay: wallet.last_day || "",
    checkedToday: wallet.last_day === day,
    bonusDone: wallet.bonus_day === day,
    puzzle,
    canSuggest: wallet.suggestion_week !== cnWeek(day),
    ...extra
  };
}

async function walletLog(id, wallet, day, kind, reward) {
  wallet.logs = Array.isArray(wallet.logs) ? wallet.logs : [];
  wallet.logs.push({ day, kind, reward, at: new Date().toISOString() });
  if (wallet.logs.length > 200) wallet.logs = wallet.logs.slice(-200);
}

async function storageSummary(withCapacity) {
  const { readonly } = await flags();
  const summary = {
    mounted: true,
    writable: !readonly,
    provisioned: true,
    readonly,
    maintenance: false,
    provisionError: "",
    lastError: 0,
    filesystem: b2Config() ? "Backblaze B2 + Supabase（旧文件）" : "Supabase Storage",
    logPaused: false
  };
  if (withCapacity) {
    const used = await files.totalUsed();
    summary.total = QUOTA;
    summary.free = Math.max(0, QUOTA - used);
  }
  return summary;
}

async function networkStatus() {
  const { ceiling } = await flags();
  return {
    connectedDevices: await count("mb_sessions", "select=token"),
    maxDevices: 8,
    allocation: "on-demand",
    transferKiBps: ceiling,
    ceilingKiBps: ceiling,
    activeDownloads: 0,
    activeUploads: 0,
    downloadKiBps: 0,
    uploadKiBps: 0
  };
}

/** 会话身份 + 预览令牌（媒体标签没法带 Authorization 头） */
async function identify(req, url) {
  const session = await auth.identity(req);
  if (session) return session;
  const grant = await auth.resolveGrant(url.searchParams.get("grant"));
  if (!grant) return null;
  return {
    name: grant.profile ? grant.profile.replace(/-[0-9a-f]{8}$/, "") : "",
    profile: grant.profile || "",
    admin: !!grant.admin,
    advanced: !!grant.advanced,
    token: "",
    grantPath: grant.path
  };
}

/* ---------------- 文件下载 / 上传 ---------------- */

async function serveFile(req, res, url) {
  const logName = url.searchParams.get("log");
  if (logName) {
    const id = await auth.identity(req);
    if (!id?.admin) return fail(res, 403, "需要管理员权限");
    const body = await logs.logText(logName);
    if (body === null) return fail(res, 404, "日志不存在");
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(body);
  }

  const path = url.searchParams.get("path");
  if (!pathValid(path)) return fail(res, 403, "无权访问该文件");
  const id = await identify(req, url);
  if (id?.grantPath && id.grantPath !== path) return fail(res, 403, "预览凭证与文件不匹配");
  if (!(await acl.accessFile(id, path, ACTION.READ))) return fail(res, 403, "无权访问该文件");

  const row = await files.statRow(path);
  if (!row || row.is_dir) return fail(res, 404, "文件不存在");
  const size = Number(row.size) || 0;
  const version = `${size}-${new Date(row.mtime).getTime()}`;
  const etag = `W/"${sha256(Buffer.from(version)).slice(0, 24)}"`;
  const range = req.headers.range;
  const parsed = parseRange(range, size);
  if (parsed.status === 416) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${size}`);
    return res.end();
  }

  const baseHeaders = {
    "Content-Type": mime(path),
    "Accept-Ranges": "bytes",
    ETag: etag,
    "x-file-version": version,
    "Cache-Control": "no-store"
  };

  if (req.method === "HEAD") {
    res.statusCode = 200;
    for (const [key, value] of Object.entries(baseHeaders)) res.setHeader(key, value);
    res.setHeader("Content-Length", String(size));
    return res.end();
  }

  const normalizedRange = parsed.status === 206 ? `bytes=${parsed.start}-${parsed.start + parsed.length - 1}` : undefined;
  const upstream = await storageGet(path, normalizedRange, row.storage);
  if (!upstream.ok) return fail(res, upstream.status === 404 || upstream.status === 400 ? 404 : 502, "文件读取失败，请刷新重试");
  if (parsed.status === 206 && (upstream.status !== 206 || upstream.headers.get("content-range") !== `bytes ${parsed.start}-${parsed.start + parsed.length - 1}/${size}`)) {
    await upstream.body?.cancel();
    return fail(res, 502, "存储返回了不匹配的 Range 响应");
  }
  const headers = { ...baseHeaders };
  if (parsed.status === 206) {
    headers["Content-Range"] = `bytes ${parsed.start}-${parsed.start + parsed.length - 1}/${size}`;
    headers["Content-Length"] = String(parsed.length);
  } else {
    headers["Content-Length"] = String(size);
  }
  res.statusCode = parsed.status;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  if (!upstream.body) return res.end();
  const { Readable } = await import("node:stream");
  // 等数据真正写完再返回，避免宿主把函数判为“已结束”而截断响应
  await new Promise((resolve, reject) => {
    res.on("finish", resolve);
    res.on("error", reject);
    Readable.fromWeb(upstream.body).pipe(res);
  });
  return undefined;
}

/* ---------------- 离线网页预览：/site/<令牌>/<路径> ----------------
   记忆宝里的 .html 不走 /api/file，而是走这条“目录形态”的路径：
   页面里写 ./style.css、../img/a.png 时，浏览器会拼成 /site/<令牌>/<原目录>/style.css，
   还是落回这里，所以整站静态文件都能相对引用。
   权限只认 10 分钟预览令牌，且文件必须落在令牌授权的目录里。 */

const WEB_DOC = /^text\/html|^image\/svg\+xml/i;

function siteMiss(res, message) {
  const body = Buffer.from(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>网页没有打开</title>' +
    '<style>html,body{margin:0;height:100%}body{display:flex;align-items:center;justify-content:center;' +
    'background:#f6f3ea;color:#4a473f;font:16px/1.9 "KaiTi","Noto Serif SC",serif;padding:24px}' +
    'div{max-width:30em}b{display:block;font-family:"SimHei",sans-serif;font-size:14px;' +
    'letter-spacing:2px;color:#a3691c;margin-bottom:10px;font-weight:400}</style></head>' +
    `<body><div><b>离线网页</b>${message}</div></body></html>`,
    "utf8"
  );
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", String(body.length));
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
  return undefined;
}

export async function serveSiteFile(req, res, { token, p }) {
  const grant = await auth.resolveGrant(token);
  if (!grant) return siteMiss(res, "预览链接过期了（有效期 10 分钟）。回到记忆宝，再点一次这个网页就能打开。");

  // p 已经由调用方解过一次码，这里不能再 decode，否则文件名里的 % 会二次解码出错
  const asked = "/" + String(p || "").replace(/^\/+/, "");
  if (!pathValid(asked)) return siteMiss(res, "文件名里有不支持的字符，先改成中英文字母、数字再试。");
  if (!pathWithin(asked, grant.path)) return siteMiss(res, "这个文件不在本次授权的目录里，回到记忆宝重新打开。");

  const ident = {
    name: grant.profile ? grant.profile.replace(/-[0-9a-f]{8}$/, "") : "",
    profile: grant.profile || "",
    admin: !!grant.admin,
    advanced: !!grant.advanced,
    token: "",
    grantPath: grant.path
  };

  let target = asked;
  let row = await files.statRow(target);
  if (row?.is_dir) {
    target = joinPath(target, "index.html");
    row = await files.statRow(target);
  }
  if (!row || row.is_dir) return siteMiss(res, "文件不见了，可能已经被移动或删除。");
  if (!(await acl.accessFile(ident, target, ACTION.READ))) return siteMiss(res, "当前账号没有这个网页的读取权限。");

  const size = Number(row.size) || 0;
  const type = mime(target);
  const headers = {
    "Content-Type": /^(text\/|application\/(javascript|json)|image\/svg)/i.test(type) && !/charset=/i.test(type) ? `${type}; charset=utf-8` : type,
    "Content-Length": String(size),
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(nameOf(target))}`
  };
  // 只给网页文档加沙箱：就算有人把 /site/... 直接粘进地址栏单独打开，
  // 它也是一个不透明源，读不到本站的 Cookie 与 localStorage。
  // 隔离 iframe 的 ES 模块、字体和 fetch 使用不透明来源。仅限已授权的预览响应。
  if (req.headers.origin === 'null') headers['Access-Control-Allow-Origin'] = 'null';
  headers['Vary'] = 'Origin';
  if (WEB_DOC.test(type)) {
    headers["Content-Security-Policy"] = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";
  }

  if (req.method === "HEAD") {
    res.statusCode = 200;
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    return res.end();
  }

  const upstream = await storageGet(row.path || target, undefined, row.storage);
  if (!upstream.ok || !upstream.body) return siteMiss(res, "从存储读取失败，刷新一次再试。");
  res.statusCode = 200;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  const { Readable } = await import("node:stream");
  await new Promise((resolve, reject) => {
    res.on("finish", resolve);
    res.on("error", reject);
    Readable.fromWeb(upstream.body).pipe(res);
  });
  return undefined;
}

/** 按存储对象名直接输出文件：聊天附件预览与下载（调用方已做权限校验） */
async function sendStoredFile(req, res, storedPath, name, url) {
  const row = await files.statRow(storedPath);
  if (!row || row.is_dir || !row.storage) return fail(res, 404, "文件不存在");
  const size = Number(row.size) || 0;
  const parsed = parseRange(req.headers.range, size);
  if (parsed.status === 416) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${size}`);
    return res.end();
  }
  const rangeHeader = parsed.status === 206 ? `bytes=${parsed.start}-${parsed.start + parsed.length - 1}` : undefined;
  const upstream = req.method === "HEAD"
    ? await storageHead(storedPath, row.storage)
    : await storageGet(storedPath, rangeHeader, row.storage);
  if (!upstream.ok) return fail(res, 502, "文件读取失败，请稍后重试");
  const type = mime(name || storedPath) || "application/octet-stream";
  const inline = /^(image\/|application\/pdf|text\/|audio\/|video\/)/.test(type);
  const safe = String(name || "file").replace(/["\\\r\n]/g, "_");
  res.statusCode = parsed.status === 206 ? 206 : 200;
  res.setHeader("Content-Type", type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(safe)}`);
  if (parsed.status === 206) {
    res.setHeader("Content-Range", `bytes ${parsed.start}-${parsed.start + parsed.length - 1}/${size}`);
    res.setHeader("Content-Length", String(parsed.length));
  } else if (size) {
    res.setHeader("Content-Length", String(size));
  }
  if (req.method === "HEAD" || !upstream.body) return res.end();
  const { Readable } = await import("node:stream");
  await new Promise((resolve, reject) => {
    res.on("finish", resolve);
    res.on("error", reject);
    Readable.fromWeb(upstream.body).pipe(res);
  });
}

async function uploadFile(req, res, url) {
  const id = await auth.identity(req);
  if (!id) return fail(res, 401, "请先登录");
  const { readonly } = await flags();
  if (readonly) return fail(res, 403, "存储处于只读模式");
  const path = url.searchParams.get("path");
  const create = url.searchParams.get("create") === "1";
  if (!pathValid(path)) return fail(res, 403, "无权写入");
  if (!(await acl.accessFile(id, path, create ? ACTION.CREATE : ACTION.MODIFY))) {
    return fail(res, 403, "无权写入");
  }
  const editKey = String(req.headers["x-edit-key"] || "");
  if (editKey && !(await validEdit(id, path, editKey))) {
    return fail(res, 409, "编辑凭证已失效，请重新打开文件后再保存");
  }
  if (videoBlocked(id, path)) return fail(res, 403, "服务器不开放视频上传，请换用图床或网盘分享视频");
  const limit = create ? BODY_LIMIT : 1024 * 1024;
  let buffer;
  try {
    buffer = await readBody(req, limit);
  } catch (error) {
    return fail(res, 413, create ? "文件超过服务器单次上传上限（4.5 MB）" : "文本编辑单次上限为 1 MiB");
  }
  const existing = await files.statRow(path);
  const over = await quotaCheck(path, buffer.length, existing && !existing.is_dir ? existing.size : 0);
  if (over.error) return fail(res, over.status, over.error);
  const result = await files.writeBytes(path, buffer, { create, owner: id.profile });
  if (result.error) return fail(res, result.error === "文件已存在" ? 409 : 403, result.error);
  if (create) await acl.accessClaim(id, path);
  await logs.log("write", `${path} ${id.name}`);
  return json(res, {});
}

/* ---------------- 大文件直传 ---------------- */

/* 直传只是把「请求体」这一跳改成浏览器 → Storage 的直连，
   权限判定、冲突检查、日志、ACL 归属都和 PUT /api/file 保持一致。 */

const USER_QUOTA = Number(process.env.MB_USER_QUOTA_BYTES || 1024 * 1024 * 1024); // 个人空间 1 GiB
const SHARED_QUOTA = Number(process.env.MB_SHARED_QUOTA_BYTES || 1024 * 1024 * 1024); // 公共空间 1 GiB

const fmtGB = value => `${(value / 1024 / 1024 / 1024).toFixed(value % (1024 * 1024 * 1024) ? 2 : 0)} GiB`;

// 拒绝视频输入：普通用户不允许上传视频（管理员不受限）
const VIDEO_RE = /\.(mp4|m4v|mov|mkv|webm|avi|flv|wmv|ts|m2ts|3gp|3g2|ogv|mpg|mpeg|mpe)$/i;

function videoBlocked(id, path) {
  return !id.admin && VIDEO_RE.test(String(path || ""));
}

/** 某个目录子树已用的字节数 */
async function treeUsed(prefix) {
  const rows = await select("mb_files", "select=path,size&is_dir=eq.false&limit=10000");
  return (rows || []).reduce(
    (sum, row) => (row.path === prefix || row.path.startsWith(prefix + "/") ? sum + Number(row.size || 0) : sum),
    0
  );
}

/**
 * 上传配额（软限制）：个人空间 /users/<自己> 1 GiB，公共空间 /shared 1 GiB。
 * incoming 为本次要写入的字节数；覆盖写时扣除旧文件的大小。
 */
async function quotaCheck(path, incoming, replacedSize = 0) {
  if (!Number.isFinite(incoming) || incoming <= 0) return {};
  const effective = incoming - Number(replacedSize || 0);
  if (effective <= 0) return {};
  const owner = /^\/users\/([^/]+)/.exec(path);
  if (owner) {
    const used = await treeUsed(`/users/${owner[1]}`);
    if (used + effective > USER_QUOTA) {
      return { error: `个人空间已满：已用 ${fmtGB(used)} / 上限 ${fmtGB(USER_QUOTA)}，请先清理一些文件`, status: 413 };
    }
    return {};
  }
  if (path === "/shared" || path.startsWith("/shared/")) {
    const used = await treeUsed("/shared");
    if (used + effective > SHARED_QUOTA) {
      return { error: `公共空间已满：已用 ${fmtGB(used)} / 上限 ${fmtGB(SHARED_QUOTA)}，请先清理一些文件`, status: 413 };
    }
  }
  return {};
}

async function uploadGuard(id, path, create) {
  if (!id) return { error: "请先登录", status: 401 };
  const { readonly } = await flags();
  if (readonly) return { error: "存储处于只读模式", status: 403 };
  if (!pathValid(path)) return { error: "无权写入", status: 403 };
  if (!(await acl.accessFile(id, path, create ? ACTION.CREATE : ACTION.MODIFY))) {
    return { error: "无权写入", status: 403 };
  }
  const existing = await files.statRow(path);
  if (existing?.is_dir) return { error: "同名目录已存在", status: 409 };
  if (create && existing) return { error: "文件已存在", status: 409 };
  if (existing && !existing.storage) return { error: "旧文件受保护，请另存新文件", status: 409 };
  return { existing: existing && !existing.is_dir ? existing : null };
}

/** POST /api/upload/sign → { upload, expires } 浏览器拿着 upload 直接 PUT */
async function signUpload(req, res, id, input) {
  const path = text(input, "path");
  const create = flag(input, "create");
  const declared = num(input, "size");
  const guard = await uploadGuard(id, path, create);
  if (guard.error) return fail(res, guard.status, guard.error);
  if (videoBlocked(id, path)) return fail(res, 403, "服务器不开放视频上传，请换用图床或网盘分享视频");
  if (declared > MAX_UPLOAD) {
    return fail(res, 413, `单个文件上限为 ${Math.round(MAX_UPLOAD / 1048576)} MiB`);
  }
  const over = await quotaCheck(path, declared, guard.existing?.size);
  if (over.error) return fail(res, over.status, over.error);
  const editKey = String(req.headers["x-edit-key"] || "");
  if (editKey && !(await validEdit(id, path, editKey))) {
    return fail(res, 409, "编辑凭证已失效，请重新打开文件后再保存");
  }
  if (LOCAL_DIRECT) {
    const token = sha256(Buffer.from(`${path}:${Date.now()}:${Math.random()}`)).slice(0, 32);
    localTickets.set(token, { path, owner: id.profile, create, until: Date.now() + 10 * 60 * 1000 });
    return json(res, { upload: `/api/mb/upload/local?token=${token}`, ticket: token, expires: 600 });
  }
  const issued = await issueUpload(id.profile, path, create, declared);
  if (process.env.MB_UPLOAD_DIRECT !== "1") {
    // 浏览器直连 Supabase Storage 在部分网络环境不可达（表现为 Failed to fetch），
    // 默认改走服务器中转：PUT /api/mb/upload/proxy?ticket=…，由服务端转发到对象存储。
    issued.upload = `/api/mb/upload/proxy?ticket=${issued.ticket}`;
  }
  return json(res, issued);
}

/** POST /api/upload/commit → 文件已在对象存储里，补上索引/大小/时间 */
async function commitUpload(req, res, id, input) {
  const path = text(input, "path");
  const create = flag(input, "create");
  const guard = await uploadGuard(id, path, create);
  if (guard.error) return fail(res, guard.status, guard.error);
  if (videoBlocked(id, path)) return fail(res, 403, "服务器不开放视频上传");
  const editKey = String(req.headers["x-edit-key"] || "");
  if (editKey && !(await validEdit(id, path, editKey))) return fail(res, 409, "编辑凭证已失效");
  const register = async (size, storage) => {
    const over = await quotaCheck(path, size, guard.existing?.size);
    if (over.error) throw Object.assign(new Error(over.error), { status: over.status });
    await files.registerFile(path, size, storage, { create });
  };
  if (LOCAL_DIRECT) {
    const token = text(input, "ticket");
    const ticket = localTickets.get(token);
    if (!ticket || ticket.owner !== id.profile || ticket.path !== path || ticket.create !== create || !ticket.uploaded || ticket.until < Date.now()) return fail(res, 400, "上传凭证无效或文件尚未上传");
    await register(ticket.size, ticket.storage);
    localTickets.delete(token);
  } else {
    const ticket = await uploadTicket(text(input, "ticket"), id.profile, path, create);
    await completeUpload(ticket, register, MAX_UPLOAD);
  }
  if (create) await acl.accessClaim(id, path);
  await logs.log("write", `${path} ${id.name}`);
  return json(res, {});
}

/** PUT /api/upload/local —— 只在本地预览（MB_DIRECT_LOCAL=1）时存在 */
async function localUpload(req, res, url) {
  const ticket = localTickets.get(url.searchParams.get("token") || "");
  if (!ticket || ticket.until < Date.now()) return fail(res, 403, "上传凭证已失效，请重试");
  const id = await auth.identity(req);
  if (!id || id.profile !== ticket.owner || ticket.uploaded) return fail(res, 403, "上传凭证不属于当前用户或已使用");
  const buffer = await readBody(req, MAX_UPLOAD);
  const { newStorage } = await import("../lib/supa.js");
  ticket.storage = newStorage(ticket.path, id.profile);
  await storagePut(ticket.path, buffer, String(req.headers["content-type"] || mime(ticket.path)), ticket.storage);
  ticket.size = buffer.length;
  ticket.uploaded = true;
  return json(res, {});
}

/** PUT /api/upload/proxy?ticket=… —— 服务器代为 PUT 到对象存储（浏览器直连 Storage 不可达时的中转） */
async function proxyUpload(req, res, url) {
  const token = url.searchParams.get("ticket") || "";
  if (!/^[0-9a-f]{64}$/.test(token)) return fail(res, 403, "上传凭证无效");
  const rows = await select("mb_uploads", `token=eq.${token}&select=*`);
  const row = rows?.[0];
  if (!row || row.state !== "pending" || !Number.isFinite(Date.parse(row.until)) || Date.parse(row.until) <= Date.now()) {
    return fail(res, 403, "上传凭证已失效，请重新上传");
  }
  const buffer = await readBody(req, MAX_UPLOAD);
  const signed = await storageSignedUpload(row.path, 600, row.storage);
  const upstream = await fetch(signed.upload, {
    method: "PUT",
    headers: {
      ...(signed.headers || {}),
      ...(row.storage.provider === 'supabase' ? { 'x-upsert': 'true' } : {}),
      "content-type": String(req.headers["content-type"] || mime(row.path) || "application/octet-stream"),
    },
    body: buffer,
  });
  if (!upstream.ok) {
    const detail = (await upstream.text().catch(() => "")).slice(0, 200);
    return fail(res, 502, `存储中转失败（${upstream.status}）${detail}`);
  }
  return json(res, {});
}

async function validEdit(id, path, key) {
  const rows = await select("mb_edit", `path=eq.${encodeURIComponent(path)}&select=*`);
  const lock = rows?.[0];
  if (!lock) return false;
  if (new Date(lock.until).getTime() < Date.now()) return false;
  return lock.key === key && lock.owner === id.token;
}

async function editLock(id, input) {
  const path = text(input, "path");
  const key = text(input, "key");
  const release = flag(input, "release");
  if (!pathValid(path) || !nonce32(key)) return { error: "编辑凭据无效" };
  if (!(await acl.accessFile(id, path, ACTION.MODIFY))) return { error: "无权编辑该文件" };
  const rows = await select("mb_edit", `path=eq.${encodeURIComponent(path)}&select=*`);
  const lock = rows?.[0];
  const live = lock && new Date(lock.until).getTime() > Date.now();
  if (release) {
    if (lock && lock.key === key) await remove("mb_edit", `path=eq.${encodeURIComponent(path)}`);
    return {};
  }
  if (live && lock.key !== key) return { error: "文件正在其他窗口编辑，请稍后再试" };
  await insert(
    "mb_edit",
    { path, owner: id.token, key, until: new Date(Date.now() + 5 * 60 * 1000).toISOString() },
    { prefer: "resolution=merge-duplicates,return=minimal" }
  );
  return {};
}

// AI history is scoped by the authenticated, immutable account profile.
function aiHistoryPrefix(id) {
  return "aihistory:v1:" + Buffer.from(id.profile).toString("hex") + ":";
}

/* ---------------- GET ---------------- */

async function handleGet(req, res, url, route) {
  const id = await auth.identity(req);
  const query = name => url.searchParams.get(name);

  if (route === "/api/ai-history") {
    res.setHeader("Cache-Control", "private, no-store");
    if (!id?.profile) return fail(res, 401, "请先登录");
    const source = query("source");
    if (!["chat", "mascot", "image"].includes(source)) return fail(res, 400, "记录来源无效");
    const offset = Math.min(2000, Math.max(0, Number.parseInt(query("offset"), 10) || 0));
    const prefix = aiHistoryPrefix(id) + source + ":";
    const rows = await select("mb_meta", `k=like.${prefix}*&select=v&order=k.desc&limit=21&offset=${offset}`);
    return json(res, { items: (rows || []).slice(0, 20).map(row => row.v), more: (rows || []).length > 20 });
  }

  if (route === "/api/network") return json(res, await networkStatus());

  /* ---- Google OAuth（浏览器直接跳转，不走 JSON） ---- */
  if (route === "/api/google/start") {
    if (!extauth.googleConfigured()) return fail(res, 503, "Google 登录未配置");
    const proto = String(req.headers["x-forwarded-proto"] || "https");
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    const origin = `${proto}://${host}`;
    return redirect(res, extauth.googleAuthUrl(origin));
  }
  if (route === "/api/google/callback") {
    const proto = String(req.headers["x-forwarded-proto"] || "https");
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    const origin = `${proto}://${host}`;
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const back = (fragment) => `${origin}/welcome.html${fragment}`;
    if (!extauth.googleConfigured()) return redirect(res, back("#mb-error=" + encodeURIComponent("Google 登录未配置")));
    const result = await extauth.googleHandleCallback({
      code: query("code"), state: query("state"), origin, ip
    });
    if (result.error) return redirect(res, back("#mb-error=" + encodeURIComponent(result.error)));
    await logs.log("login", result.session.name);
    return redirect(res, back("#mb-token=" + result.session.token));
  }


  // 引导页文案：公开可读（未登录访客也要能看到）
  if (route === "/api/site") return json(res, await sitePayload());

  // 友情链接：公开可读
  if (route === "/api/links") return json(res, await linksPayload());

  // 小游戏排行榜：公开可读（按分数降序，每人每游戏仅最高分一条）
  if (route === "/api/game-scores") {
    const game = (query("game") || "life-restart").slice(0, 40);
    const limit = Math.min(Math.max(Number(query("limit") || 50), 1), 100);
    const rows = await select(
      "mb_game_scores",
      `game=eq.${encodeURIComponent(game)}&select=name,display,score,age,judge,talents,created_at&order=score.desc,created_at.asc&limit=${limit}`
    );
    const me = id ? rows.find(r => r.name === id.name) : null;
    return json(res, { list: rows, mine: me || null, me: id ? id.name : "" });
  }

  if (route === "/api/session") {
    return json(res, {
      user: id ? id.name : "",
      profile: id ? id.profile : "",
      admin: !!id?.admin,
      advanced: !!id?.advanced,
      realName: id ? id.realName : "",
      gender: id ? id.gender : "",
      registration: (await flags()).registration,
      network: await networkStatus(),
      storage: await storageSummary(false)
    });
  }

  if (route === "/api/checkin") {
    if (!id) return fail(res, 401, "请先登录才能签到");
    return json(res, checkinPayload(id, await walletRow(id)));
  }

  if (route === "/api/users") {
    if (!id) return fail(res, 401, "请先登录");
    return json(res, { users: await auth.listPublic() });
  }

  if (route === "/api/usage/me") {
    if (!id) return fail(res, 401, "请先登录");
    // 只查一次 mb_files，避免三次串行数据库查询把页面卡在「正在读取…」。
    // 查询超过 8 秒直接降级返回，保证前端一定能结束 loading。
    const degraded = () => json(res, {
      user: { used: 0, quota: USER_QUOTA },
      shared: { used: 0, quota: SHARED_QUOTA },
      groups: [],
      degraded: true
    });
    try {
      const rows = await Promise.race([
        select("mb_files", "select=path,size&is_dir=eq.false&limit=10000"),
        new Promise((_, reject) => setTimeout(() => reject(new Error("usage query timeout")), 8000))
      ]);
      let mine = 0, shared = 0;
      const groupMap = new Map();
      for (const row of rows || []) {
        const bytes = Number(row.size || 0);
        const path = String(row.path || "");
        if (path === `/users/${id.name}` || path.startsWith(`/users/${id.name}/`)) mine += bytes;
        if (path === "/shared" || path.startsWith("/shared/")) shared += bytes;
        const parts = path.split("/").filter(Boolean);
        const key = "/" + (parts[0] || "");
        groupMap.set(key, (groupMap.get(key) || 0) + bytes);
      }
      const groups = [...groupMap.entries()].sort((a, b) => b[1] - a[1])
        .map(([path, bytes]) => ({ path, bytes }));
      return json(res, {
        user: { used: mine, quota: USER_QUOTA },
        shared: { used: shared, quota: SHARED_QUOTA },
        groups
      });
    } catch (error) {
      console.error("usage/me failed", error);
      return degraded();
    }
  }

  // 头像：公开可读，供个人主页、聊天室、用户列表共用
  if (route === "/api/avatars") {
    const rows = await select("mb_prefs", "k=eq.avatar&select=name,v");
    const avatars = {};
    for (const row of rows || []) {
      const value = typeof row.v?.url === "string" ? row.v.url.trim().slice(0, 400) : "";
      if (value) avatars[row.name] = value;
    }
    return json(res, { avatars });
  }

  if (route === "/api/prefs") {
    if (!id) return fail(res, 401, "请先登录");
    const key = String(url.searchParams.get("key") || "");
    if (!/^[a-z0-9_-]{1,32}$/i.test(key)) return fail(res, 400, "偏好键名无效");
    const rows = await select("mb_prefs", `name=eq.${encodeURIComponent(id.name)}&k=eq.${encodeURIComponent(key)}&select=v`);
    return json(res, rows?.[0]?.v ?? {});
  }

  if (route === "/api/secret") {
    if (!id) return fail(res, 401, "请先登录");
    return json(res, await secrets.secretStatus(id.name));
  }

  if (route === "/api/announcement") {
    const bytes = await files.readText(ANNOUNCEMENT, 16384);
    const content = bytes ? bytes.toString("utf8") : "";
    const version = sha256(Buffer.from(content, "utf8"));
    return json(res, { version, text: content, etag: `W/"${version.slice(0, 24)}"` });
  }

  /* 聊天附件读取：只有该会话的参与者能取到（点开文件消息、图片预览都用它） */
  if (route === "/api/chatfile") {
    if (!id) return fail(res, 401, "请先登录");
    const attachment = await chat.attachment(id, query("peer") || "group", Number(query("message") || 0));
    if (!attachment) return fail(res, 404, "附件不存在或无权查看");
    return await sendStoredFile(req, res, attachment.source, attachment.name, url);
  }

  if (route === "/api/list") {
    const path = query("path");
    if (!pathValid(path) || !(await acl.accessFile(id, path, ACTION.READ))) {
      return fail(res, 403, "无权访问目录");
    }
    const page = await files.listDir(path, Number(query("offset") || 0));
    if (!page) return fail(res, 404, "目录不存在");
    const entries = [];
    for (const entry of page.entries) {
      const child = joinPath(path, entry.name);
      if (!(await acl.accessFile(id, child, ACTION.READ))) continue;
      entries.push({ ...entry, modifiable: await acl.accessFile(id, child, ACTION.MODIFY) });
    }
    const probe = joinPath(path, "__new__");
    return json(res, {
      entries,
      more: page.more,
      nextOffset: page.nextOffset,
      modifiable: await acl.accessFile(id, path, ACTION.MODIFY),
      creatable: await acl.accessFile(id, probe, ACTION.CREATE)
    });
  }

  if (route === "/api/reader-index") {
    const path = query("path");
    if (!pathValid(path) || !(await acl.accessFile(id, path, ACTION.READ))) {
      return fail(res, 403, "无权读取该文件索引");
    }
    const rows = await select("mb_reader", `path=eq.${encodeURIComponent(path)}&select=*`);
    const row = rows?.[0];
    if (!row) return json(res, {});
    return json(res, { version: row.version, type: row.type, index: row.data });
  }

  if (route === "/api/chat" || route === "/api/chat/summary") {
    if (!id) return fail(res, 401, "请先登录后进入聊天室");
    if (route === "/api/chat/summary") return json(res, await chat.summary(id));
    return json(
      res,
      await chat.getMessages(id, query("peer") || "group", Number(query("before") || 0), Number(query("after") || 0))
    );
  }

  if (route === "/api/transfers") {
    if (!id) return fail(res, 401, "请先登录");
    return json(res, { job: query("job") || "", running: false, done: true, target: "" });
  }

  if (route === "/api/settings") {
    if (!id) return fail(res, 401, "请先登录");
    const rows = await select("mb_settings", `profile=eq.${encodeURIComponent(id.profile)}&select=data`);
    return json(res, rows?.[0]?.data || {});
  }

  if (route === "/api/rights") {
    const path = query("path");
    if (!id) return fail(res, 403, "需要管理员权限");
    const data = await acl.accessRights(id, path);
    return data ? json(res, data) : fail(res, 403, "无权管理权限");
  }

  if (!id || !id.admin) return fail(res, 403, "需要管理员权限");

  if (route === "/api/admin/status") {
    const { media, registration } = await flags();
    return json(res, {
      storage: await storageSummary(true),
      users: await auth.listUsers(),
      sessions: await auth.listSessions(),
      clients: [],
      network: await networkStatus(),
      httpStackFree: 8192,
      uptime: Math.floor(process.uptime()),
      freeHeap: 0,
      internalHeap: 0,
      minimumHeap: 0,
      resetReason: 0,
      media,
      registration
    });
  }
  if (route === "/api/admin/logs") return json(res, await logs.logEntries());
  if (route === "/api/admin/usage") return json(res, await files.usage());

  return fail(res, 404, "接口不存在");
}

/* ---------------- POST ---------------- */

async function handlePost(req, res, url, route) {
  const id = await auth.identity(req);
  const input = (await readJSON(req, 1024 * 1024)) || {};
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();

  if (route === "/api/ai-history") {
    res.setHeader("Cache-Control", "private, no-store");
    if (!id?.profile) return fail(res, 401, "请先登录");
    const source = input.source;
    if (!["chat", "mascot", "image"].includes(source) || typeof input.id !== "string" || !/^[a-z0-9-]{6,70}$/.test(input.id)) {
      return fail(res, 400, "记录标识无效");
    }
    const k = aiHistoryPrefix(id) + source + ":" + input.id;
    if (input.action === "delete") {
      await remove("mb_meta", `k=eq.${k}`);
      return json(res, { ok: true });
    }
    const v = { id: input.id, source, title: String(input.title || "").slice(0, 240), at: Date.now() };
    if (source === "image") {
      v.model = String(input.model || "").slice(0, 120);
      v.size = String(input.size || "").slice(0, 32);
      if (typeof input.path === "string" && input.path.startsWith(`/users/${id.name}/图片工作室/`) && pathValid(input.path)) v.path = input.path;
    } else {
      if (!Array.isArray(input.messages) || !input.messages.length) return fail(res, 400, "没有可保存的消息");
      v.messages = input.messages.slice(-100).filter(m => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string")
        .map(m => ({ role: m.role, content: m.content.slice(0, 20000), at: Number(m.at) || v.at }));
      if (!v.messages.length) return fail(res, 400, "没有可保存的消息");
    }
    if (Buffer.byteLength(JSON.stringify(v)) > 512 * 1024) return fail(res, 413, "对话太长，请开启新对话");
    await insert("mb_meta", { k, v }, { prefer: "resolution=merge-duplicates,return=minimal" });
    return json(res, { ok: true });
  }

  /* ---- yjy币：每日签到 ---- */
  if (route === "/api/checkin") {
    if (!id) return fail(res, 401, "请先登录才能签到");
    const day = cnDay();
    const wallet = await walletRow(id);
    if (wallet.last_day === day) return json(res, checkinPayload(id, wallet, { already: true, reward: 0 }));

    const streak = wallet.last_day === dayBefore(day) ? (Number(wallet.streak) || 0) + 1 : 1;
    const reward = streak === 1 ? 1 : (streak % 5 === 0 ? 4 : 2);
    const next = {
      ...wallet,
      balance: (Number(wallet.balance) || 0) + reward,
      streak,
      last_day: day,
      bonus_day: ""
    };
    await walletLog(id, next, day, "checkin", reward);
    await saveWallet(id.profile, next);
    return json(res, checkinPayload(id, next, { reward, streak }));
  }

  /* ---- yjy币：高级签到（答对今日小题 +2） ---- */
  if (route === "/api/checkin/bonus") {
    if (!id) return fail(res, 401, "请先登录");
    const day = cnDay();
    const wallet = await walletRow(id);
    if (wallet.last_day !== day) return fail(res, 403, "今天还没有签到，先签一次吧");
    if (wallet.bonus_day === day) return json(res, checkinPayload(id, wallet, { already: true, reward: 0 }));
    const answer = Number(input.answer);
    if (!Number.isFinite(answer)) return fail(res, 400, "请填一个数字");
    if (answer !== dailyPuzzle(day).answer) return fail(res, 400, "差一点，再想想");

    const reward = 2;
    const next = {
      ...wallet,
      balance: (Number(wallet.balance) || 0) + reward,
      bonus_day: day
    };
    await walletLog(id, next, day, "bonus", reward);
    await saveWallet(id.profile, next);
    return json(res, checkinPayload(id, next, { reward }));
  }

  /* ---- yjy币：给 wq 提建议（50 字以上，每周一次 +5） ---- */
  if (route === "/api/checkin/suggestion") {
    if (!id) return fail(res, 401, "请先登录");
    const body = text(input, "text").trim();
    if (body.length < 50) return fail(res, 400, "建议至少写 50 个字，现在只有 " + body.length + " 个");
    const day = cnDay();
    const week = cnWeek(day);
    const wallet = await walletRow(id);
    if (wallet.suggestion_week === week) return fail(res, 409, "这周的建议奖励已经领过了，下周再来");

    const reward = 5;
    const next = {
      ...wallet,
      balance: (Number(wallet.balance) || 0) + reward,
      suggestion_week: week
    };
    next.suggestions = Array.isArray(next.suggestions) ? next.suggestions : [];
    next.suggestions.push({ who: id.name, text: body.slice(0, 4000), week, reward, at: new Date().toISOString() });
    if (next.suggestions.length > 50) next.suggestions = next.suggestions.slice(-50);
    await walletLog(id, next, day, "suggestion", reward);
    await saveWallet(id.profile, next);
    return json(res, checkinPayload(id, next, { reward }));
  }

  if (route === "/api/login") {
    const session = await auth.login(text(input, "name"), text(input, "password"), ip, text(input, "device"));
    if (!session) return fail(res, 401, "账号或密码错误、请求过频或会话已满");
    await logs.log("login", session.name);
    return json(res, session);
  }

  /* ---- 邮箱验证码登录 ---- */
  if (route === "/api/email/code") {
    const result = await extauth.sendEmailCode(text(input, "email").trim().toLowerCase(), ip);
    if (result.error) return fail(res, 429, result.error);
    return json(res, {});
  }
  if (route === "/api/email/login") {
    const result = await extauth.emailCodeLogin(
      text(input, "email").trim().toLowerCase(), text(input, "code"), ip, text(input, "device")
    );
    if (result.error) return fail(res, 401, result.error);
    await logs.log(result.created ? "register-email" : "login-email", result.session.name);
    return json(res, { ...result.session, created: !!result.created });
  }

  /* 提交小游戏成绩：需登录，绑定账号，每人每游戏仅保留最高分 */
  if (route === "/api/game-scores") {
    if (!id) return fail(res, 401, "请先登录后再提交成绩");
    const game = text(input, "game").slice(0, 40) || "life-restart";
    if (!/^[a-z0-9_-]+$/i.test(game)) return fail(res, 400, "游戏标识不合法");
    const score = Math.floor(Number(input.score));
    const age = Math.floor(Number(input.age));
    if (!Number.isFinite(score) || score < 0 || score > 100000) return fail(res, 400, "分数不合法");
    if (!Number.isFinite(age) || age < 0 || age > 100000) return fail(res, 400, "享年不合法");
    const judge = text(input, "judge").slice(0, 20);
    const talents = Array.isArray(input.talents) ? input.talents.slice(0, 10).map(v => String(v).slice(0, 60)) : [];
    const display = (id.realName || id.name).slice(0, 40);

    const old = await select("mb_game_scores", `game=eq.${encodeURIComponent(game)}&name=eq.${encodeURIComponent(id.name)}&select=id,score&limit=1`);
    const prev = old?.[0];
    if (prev && Number(prev.score) >= score) {
      return json(res, { ok: true, updated: false, best: Number(prev.score) });
    }
    const row = { game, name: id.name, display, score, age, judge, talents, created_at: new Date().toISOString() };
    if (prev) {
      await update("mb_game_scores", `id=eq.${prev.id}`, row, { prefer: "return=minimal" });
    } else {
      await insert("mb_game_scores", row, { prefer: "return=minimal" });
    }
    const all = await select("mb_game_scores", `game=eq.${encodeURIComponent(game)}&select=score`);
    const rank = all.filter(r => Number(r.score) > score).length + 1;
    return json(res, { ok: true, updated: true, best: score, rank, total: all.length });
  }

  /* 引导页文案保存（管理员） */
  if (route === "/api/site") {
    if (!id?.admin) return fail(res, 403, "需要管理员权限");
    const sections = cleanSections(input.sections);
    if (!sections) return fail(res, 400, "内容格式不正确：每个分区至少要有标题和一段内容");
    const stored = (await meta("site", null)) || {};
    const extra = Array.isArray(stored.changelog) ? stored.changelog : [];
    await setMeta("site", { sections, changelog: extra, updatedAt: new Date().toISOString() });
    await logs.log("site-edit", id.name);
    return json(res, await sitePayload());
  }

  /* 追加一条版本记录（管理员） */
  if (route === "/api/site/changelog") {
    if (!id?.admin) return fail(res, 403, "需要管理员权限");
    const entry = {
      version: clipText(input.version, 24),
      date: clipText(input.date, 20) || new Date().toISOString().slice(0, 10),
      title: clipText(input.title, 80),
      items: Array.isArray(input.items) ? input.items.slice(0, 24).map(item => clipText(item, 400)).filter(Boolean) : []
    };
    if (!entry.version || !entry.items.length) return fail(res, 400, "版本号与至少一条更新说明必须填写");
    const stored = (await meta("site", null)) || {};
    const extra = Array.isArray(stored.changelog) ? stored.changelog : [];
    extra.push(entry);
    await setMeta("site", { ...stored, changelog: extra, updatedAt: new Date().toISOString() });
    return json(res, await sitePayload());
  }

  /* 友情链接：登录用户可添加（不能减少）；管理员可修改/删除 */
  if (route === "/api/links") {
    if (!id) return fail(res, 401, "请先登录再添加友情链接");
    const { links } = await linksPayload();
    const action = text(input, "action") || "add";

    if (action === "add") {
      const link = cleanLink({ ...input, by: id.name });
      if (!link) return fail(res, 400, "链接地址不合法，请填完整的 http(s) 网址");
      if (links.some(l => l.url === link.url)) return fail(res, 409, "这个链接已经在列表里了");
      if (links.length >= 200) return fail(res, 400, "友情链接已满，请联系管理员");
      return json(res, { links: await saveLinks([...links, link], id.name) });
    }

    if (action === "edit" && id.admin) {
      const i = num(input, "index");
      if (!Number.isInteger(i) || i < 0 || i >= links.length) return fail(res, 400, "链接序号不正确");
      const link = cleanLink({ ...links[i], ...input, by: links[i].by });
      if (!link) return fail(res, 400, "链接地址不合法");
      const next = [...links]; next[i] = link;
      return json(res, { links: await saveLinks(next, id.name) });
    }
    if (action === "remove" && id.admin) {
      const i = num(input, "index");
      if (!Number.isInteger(i) || i < 0 || i >= links.length) return fail(res, 400, "链接序号不正确");
      return json(res, { links: await saveLinks(links.filter((_, n) => n !== i), id.name) });
    }
    return fail(res, 403, "只有管理员可以修改友情链接");
  }

  if (route === "/api/register") {
    if (!(await flags()).registration) return fail(res, 403, "管理员已关闭开放注册");
    const result = await auth.register(text(input, "name"), text(input, "password"), {
      realName: text(input, "realName"),
      gender: text(input, "gender")
    });
    if (result.error) return fail(res, 409, result.error);
    await files.createUserDir(result.name);
    await logs.log("register", result.name);
    return json(res, {});
  }

  if (route === "/api/profile") {
    if (!id) return fail(res, 401, "请先登录");
    const gender = ["男", "女", "保密"].includes(input.gender) ? input.gender : undefined;
    const bio = typeof input.bio === "string" ? input.bio.slice(0, 200) : undefined;
    const patch = {};
    if (gender !== undefined) patch.gender = gender;
    if (bio !== undefined) patch.bio = bio;
    if (Object.keys(patch).length) {
      await update("mb_users", `name=eq.${encodeURIComponent(id.name)}`, patch);
    }
    return json(res, {});
  }

  if (route === "/api/prefs") {
    if (!id) return fail(res, 401, "请先登录");
    const key = text(input, "k");
    if (!/^[a-z0-9_-]{1,32}$/i.test(key)) return fail(res, 400, "偏好键名无效");
    const value = input.v;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return fail(res, 400, "偏好内容必须是对象");
    }
    if (JSON.stringify(value).length > 65536) return fail(res, 413, "偏好内容过大");
    await insert(
      "mb_prefs",
      { name: id.name, k: key, v: value },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    return json(res, {});
  }

  if (route === "/api/secret") {
    if (!id) return fail(res, 401, "请先登录");
    if (flag(input, "remove")) return json(res, await secrets.deleteSecret(id.name));
    const result = await secrets.setSecret(id.name, text(input, "key"), text(input, "provider"));
    if (result.error) return fail(res, 400, result.error);
    await logs.log("secret-set", id.name);
    return json(res, await secrets.secretStatus(id.name));
  }

  if (route === "/api/logout") {
    if (id) await auth.logout(id.token);
    return json(res, {});
  }

  if (route === "/api/password") {
    if (!id) return fail(res, 401, "请先登录");
    const target = id.admin && text(input, "name") ? text(input, "name") : id.name;
    if (!(await auth.setPassword(target, text(input, "password")))) {
      return fail(res, 400, "修改失败，密码至少 6 个字符");
    }
    if (target === id.name) {
      // 改自己的密码：setPassword 会清空该账号会话，把当前会话补回来，免得突然被登出
      await insert("mb_sessions", { token: id.token, name: id.name, ip, device: "" }).catch(() => {});
    } else {
      await logs.log("password-change", target);
    }
    return json(res, {});
  }

  if (route === "/api/grant") {
    const path = text(input, "path");
    if (!pathValid(path) || !(await acl.accessFile(id, path, ACTION.READ))) {
      return fail(res, 403, "无权预览");
    }
    return json(res, { token: await auth.grantPreview(id, path) });
  }

  // 以下都要登录
  if (!id) return fail(res, 401, "请先登录");

  if (route === "/api/settings") {
    const rows = await select("mb_settings", `profile=eq.${encodeURIComponent(id.profile)}&select=data`);
    const data = rows?.[0]?.data || {};
    if (input.book) {
      const books = Array.isArray(data.books) ? data.books : [];
      data.books = [...books.filter(book => book.path !== input.book.path || book.type !== input.book.type), input.book].slice(-32);
    }
    if (input.preferences && typeof input.preferences === "object") data.preferences = input.preferences;
    if (typeof input.announcement === "string") data.announcement = input.announcement;
    await insert(
      "mb_settings",
      { profile: id.profile, data },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    return json(res, {});
  }

  if (route === "/api/edit") return json(res, await editLock(id, input));

  if (route === "/api/mkdir" || route === "/api/delete" || route === "/api/move") {
    const path = text(input, "path");
    const to = text(input, "to");
    const action = route === "/api/mkdir" ? ACTION.CREATE : ACTION.MODIFY;
    if (!(await acl.accessFile(id, path, action)) || (route === "/api/move" && !(await acl.accessFile(id, to, ACTION.CREATE)))) {
      return fail(res, 403, "无权修改该路径");
    }
    if (route === "/api/mkdir") {
      const result = await files.mkdir(path);
      if (result.error) return fail(res, 409, result.error);
      await acl.accessClaim(id, path);
      await logs.log("mkdir", `${path} ${id.name}`);
      return json(res, {});
    }
    if (route === "/api/delete") {
      const result = await files.removeTree(path);
      if (result.error) return fail(res, 404, result.error);
      await acl.accessRelocate(path, null);
      await logs.log("delete", `${path} ${id.name}`);
      return json(res, {});
    }
    const result = await files.moveTree(path, to);
    if (result.error) return fail(res, 409, result.error);
    await acl.accessRelocate(path, to);
    await logs.log("move", `${path} → ${to} ${id.name}`);
    return json(res, {});
  }

  if (route === "/api/shortcut") {
    const target = text(input, "target");
    if (target) {
      const folder = text(input, "folder");
      if (
        !pathValid(target) ||
        !(await acl.accessFile(id, target, ACTION.READ)) ||
        !(await acl.accessFile(id, folder, ACTION.READ))
      ) {
        return fail(res, 403, "需要源文件和目标文件夹的查看权限");
      }
      const link = joinPath(folder, `${nameOf(target)}.mblink`);
      if (!pathValid(link)) return fail(res, 403, "需要源文件和目标文件夹的查看权限");
      const result = await files.writeBytes(link, Buffer.from(JSON.stringify({ target })), { create: true });
      if (result.error) return fail(res, 409, result.error);
      await acl.accessClaim(id, link);
      return json(res, {});
    }
    const path = text(input, "path");
    if (!pathValid(path) || !(await acl.accessFile(id, path, ACTION.READ))) {
      return fail(res, 403, "无权查看快捷方式");
    }
    const bytes = await files.readText(path, 4096);
    let document = null;
    try {
      document = JSON.parse(bytes.toString("utf8"));
    } catch (_) {
      document = null;
    }
    const targetPath = text(document, "target");
    if (!targetPath || !(await acl.accessFile(id, targetPath, ACTION.READ))) {
      return fail(res, 403, "无权查看快捷方式指向的文件");
    }
    const row = await files.statRow(targetPath);
    if (!row) return fail(res, 404, "快捷方式目标不存在");
    return json(res, {
      path: targetPath,
      name: row.name,
      size: Number(row.size) || 0,
      directory: !!row.is_dir,
      modifiable: await acl.accessFile(id, targetPath, ACTION.MODIFY)
    });
  }

  if (route === "/api/rights") {
    if (!id.admin) return fail(res, 403, "需要管理员权限");
    const ok = await acl.accessSet(id, text(input, "path"), Array.isArray(input.users) ? input.users : []);
    return ok ? json(res, {}) : fail(res, 403, "无权管理权限");
  }

  if (route === "/api/chat") {
    if (text(input, "stored")) return fail(res, 403, "附件只能通过文件选择器发送");
    return json(res, await chat.action(id, input));
  }

  if (route === "/api/transfers") return json(res, await transfer(id, input));

  if (route === "/api/upload/sign") return await signUpload(req, res, id, input);
  if (route === "/api/upload/commit") return await commitUpload(req, res, id, input);

  if (!id.admin) return fail(res, 403, "需要管理员权限");

  if (route === "/api/admin/readonly") {
    await setMeta("readonly", flag(input, "enabled"));
    return json(res, {});
  }
  if (route === "/api/admin/provision") {
    await files.provision();
    for (const user of await auth.listUsers()) await files.createUserDir(user.name);
    await logs.log("storage-enabled", id.name);
    return json(res, {});
  }
  if (route === "/api/admin/remount") return json(res, {});
  if (route === "/api/admin/restart") return json(res, {});
  if (route === "/api/admin/scan") {
    await setMeta("usage", await files.usage());
    return json(res, {});
  }
  if (route === "/api/admin/features") {
    await setMeta("media", flag(input, "media"));
    await setMeta("registration", flag(input, "registration"));
    await logs.log("features", id.name);
    return json(res, {});
  }
  if (route === "/api/admin/role") {
    await auth.setAdvanced(text(input, "name"), flag(input, "advanced"));
    return json(res, {});
  }
  if (route === "/api/admin/network-limit") {
    await setMeta("ceilingKiBps", num(input, "ceilingKiBps"));
    return json(res, {});
  }
  if (route === "/api/admin/delete-user") {
    const name = text(input, "name");
    if (!name || name === "admin") return fail(res, 403, "不能删除内置管理员");
    const removed = await files.removeTree(`/users/${name}`);
    if (removed.error && removed.error !== "路径不存在") return fail(res, 409, removed.error);
    await acl.accessRelocate(`/users/${name}`, null);
    await remove("mb_sessions", `name=eq.${encodeURIComponent(name)}`);
    await remove("mb_acl", `owner=like.${encodeURIComponent(name)}-%`);
    await remove("mb_users", `name=eq.${encodeURIComponent(name)}`);
    await logs.log("delete-user", id.name);
    return json(res, {});
  }
  return fail(res, 404, "接口不存在");
}

/* ---------------- 复制 / 分享任务 ---------------- */

async function transfer(id, input) {
  const kind = text(input, "kind");
  const key = text(input, "nonce");
  const path = text(input, "path");
  const folder = text(input, "folder");
  const peer = text(input, "peer");
  const conflict = text(input, "conflict");
  if (!nonce32(key)) return { error: "任务标识无效" };
  const own = `/users/${id.name}`;

  if (kind === "share") {
    if (!pathValid(path) || !pathWithin(path, own) || path === own) {
      return { error: "无权复制到该目录或分享该文件" };
    }
    if (!(await acl.accessFile(id, path, ACTION.READ))) return { error: "无权复制到该目录或分享该文件" };
    const row = await files.statRow(path);
    if (!row || row.is_dir) return { error: "无权复制到该目录或分享该文件" };
    const target = `/.memory-chat/files/${id.profile}-${key}`;
    const existing = await files.statRow(target);
    if (!existing) {
      const copied = await files.copyFile(path, target);
      if (copied.error) return { error: "文件未能发送，请重试" };
    }
    const sent = await chat.action(id, {
      action: "send",
      peer,
      nonce: key,
      stored: target,
      file: nameOf(path),
      text: "",
      size: (await files.statRow(target))?.size || 0
    });
    if (sent.error) {
      if (!existing) await files.removeTree(target).catch(() => {});
      return sent;
    }
    return { job: key, running: false, done: true, target };
  }

  let source = "";
  let target = "";
  if (kind === "receive") {
    const attachment = await chat.attachment(id, peer, num(input, "message"));
    if (!attachment) return { error: "无权复制到该目录或分享该文件" };
    if (!pathValid(folder) || !pathWithin(folder, own)) return { error: "无权复制到该目录或分享该文件" };
    source = attachment.source;
    target = joinPath(folder, attachment.name);
  } else if (kind === "copy") {
    if (!pathValid(path) || path === "/" || !pathValid(folder)) return { error: "无权复制到该目录或分享该文件" };
    if (!(await acl.accessFile(id, path, ACTION.READ))) return { error: "无权复制到该目录或分享该文件" };
    if (!id.admin) {
      const sourceOwn = pathWithin(path, own);
      const destOwn = pathWithin(folder, own);
      if (!destOwn && !(id.advanced && sourceOwn)) return { error: "无权复制到该目录或分享该文件" };
    }
    source = path;
    target = joinPath(folder, nameOf(path));
  } else {
    return { error: "不支持的任务类型" };
  }

  if (target === source || target.startsWith(source + "/")) return { error: "不能复制到自身内部" };
  if (!(await acl.accessFile(id, target, conflict === "overwrite" ? ACTION.MODIFY : ACTION.CREATE))) {
    return { error: "无权复制到该目录或分享该文件" };
  }
  if (await files.statRow(target)) {
    if (conflict === "copy") {
      target = await freeName(target);
      if (!target) return { error: "无法创建不重名的副本" };
    } else if (conflict !== "overwrite") {
      return { error: "目标已存在" };
    }
  }

  const result = conflict === "overwrite" ? await files.copyTree(source, target, { overwrite: true }) : await files.copyFile(source, target);
  if (result.error) return { error: result.error === "目标已存在" ? "目标已存在" : "复制未完成；未覆盖目标原文件，请重试" };
  if (conflict !== "overwrite") await acl.accessClaim(id, target);
  await logs.log("copy", `${source} → ${target} ${id.name}`);
  return { job: key, running: false, done: true, target };
}

/** “创建副本”：name.txt → name (2).txt */
async function freeName(target) {
  const directory = parentOf(target);
  const name = nameOf(target);
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; n < 1000; n++) {
    const next = joinPath(directory, `${base} (${n})${extension}`);
    if (!(await files.statRow(next))) return next;
  }
  return null;
}

/* ---------------- PUT ---------------- */

async function handlePut(req, res, url, route) {
  const id = await auth.identity(req);

  if (route === "/api/reader-index") {
    const path = url.searchParams.get("path");
    if (!pathValid(path) || !(await acl.accessFile(id, path, ACTION.READ))) {
      return fail(res, 403, "无权保存该文件索引");
    }
    const buffer = await readBody(req, 1024 * 1024);
    let document = null;
    try {
      document = JSON.parse(buffer.toString("utf8"));
    } catch (_) {
      return fail(res, 400, "索引格式无效");
    }
    if (!text(document, "version")) return fail(res, 400, "索引缺少版本号");
    await insert(
      "mb_reader",
      {
        path,
        version: text(document, "version"),
        type: text(document, "type"),
        data: document.index ?? null
      },
      { prefer: "resolution=merge-duplicates,return=minimal" }
    );
    return json(res, {});
  }

  if (route === "/api/admin/announcement") {
    if (!id?.admin) return fail(res, 403, "只有管理员可编辑公告");
    const key = String(req.headers["x-edit-key"] || "");
    if (!nonce32(key) || !(await validEdit(id, ANNOUNCEMENT, key))) {
      return fail(res, 409, "公告编辑凭证已失效，请重新打开公告");
    }
    const buffer = await readBody(req, 16384);
    if (buffer.length > 16384) return fail(res, 400, "公告上限 16 KiB");
    const result = await files.writeBytes(ANNOUNCEMENT, buffer, { contentType: "text/markdown; charset=utf-8" });
    if (result.error) return fail(res, 503, "公告暂时无法保存，请重试");
    await logs.log("announcement", id.name);
    return json(res, {});
  }

  return fail(res, 404, "接口不存在");
}

/* ---------------- 入口 ---------------- */

let booted = false;

/** 首次启动：建内置管理员 + 项目目录（之后靠 mb_meta.boot 标记跳过一次查询） */
async function boot() {
  if (booted) return;
  const rows = await select("mb_meta", "k=eq.boot&select=v");
  if (rows?.[0]) {
    booted = true;
    return;
  }
  await auth.ensureAdmin();
  await files.provision();
  await files.createUserDir("admin");
  await setMeta("boot", true);
  booted = true;
}

export default async function handler(req, res) {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return fail(res, 500, "服务器尚未配置 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  }
  const url = new URL(req.url, "http://localhost");
  // 路由以实际请求路径为准：部分运行时不填充 req.query.route，
  // 之前依赖它会导致 route 恒为空，所有请求落入管理员兜底。
  // 统一把 /api/mb/xxx 归一化成 /api/xxx；query.route 仅作兼容回退。
  let route = url.pathname.replace(/\/+$/, "") || "/";
  if (route === "/api/mb" || route.startsWith("/api/mb/")) {
    route = route.slice("/api/mb".length) || "/";
    route = "/api" + (route === "/" ? "" : route);
  }
  // 两级路径（/api/mb/chat/summary 等）在 Vercel 边缘不会被 catch-all 匹配，
  // 由 vercel.json 的 rewrite 改写到 /api/mb/deep?__p=chat/summary，这里还原。
  const sub = url.searchParams.get("__p");
  if (sub && /^[a-z0-9_-]+(?:\/[a-z0-9_-]+){0,2}$/i.test(sub)) route = "/api/" + sub;
  if (!route.startsWith("/api")) {
    const segments = [].concat(req.query?.route || []).filter(Boolean);
    if (segments[0] === "mb") segments.shift();
    route = "/api" + (segments.length ? "/" + segments.join("/") : "");
  }

  try {
    if (route === "/api/sbsession") return await sbsession(req, res);
    await boot();

    if (route === "/api/rawsite") {
      // 备用入口：/api/mb/rawsite?grant=&p=（本地自测与 dev-server 走这条）
      if (req.method === "GET" || req.method === "HEAD") {
        return await serveSiteFile(req, res, {
          token: url.searchParams.get("grant"),
          p: url.searchParams.get("p")
        });
      }
      return fail(res, 405, "不支持的请求方法");
    }
    if (route === "/api/file") {
      if (req.method === "GET" || req.method === "HEAD") return await serveFile(req, res, url);
      if (req.method === "PUT") return await uploadFile(req, res, url);
      return fail(res, 405, "不支持的请求方法");
    }
    if (route === "/api/upload/local") {
      if (req.method !== "PUT") return fail(res, 405, "不支持的请求方法");
      if (!LOCAL_DIRECT) return fail(res, 404, "接口不存在");
      return await localUpload(req, res, url);
    }
    if (route === "/api/upload/proxy") {
      if (req.method !== "PUT") return fail(res, 405, "不支持的请求方法");
      return await proxyUpload(req, res, url);
    }
    if (req.method === "GET") return await handleGet(req, res, url, route);
    if (req.method === "POST") return await handlePost(req, res, url, route);
    if (req.method === "PUT") return await handlePut(req, res, url, route);
    return fail(res, 405, "不支持的请求方法");
  } catch (error) {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status === 500) console.error("memory-box api error", error);
    if (res.headersSent) return res.end();
    return fail(res, status, status === 500 ? "服务器内部错误，请稍后重试" : error.message);
  }
}

export const config = { maxDuration: 60 };
