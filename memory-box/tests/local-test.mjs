/* ============================================================
   本地离线自测：用内存假数据库代替 Supabase，把主要接口跑一遍
   运行：node tests/local-test.mjs
   ============================================================ */

process.env.SUPABASE_URL = "http://fake.supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
process.env.MB_ADMIN_PASSWORD = "zzhdzj";
process.env.MB_BUCKET = "memory";
process.env.MB_DIRECT_LOCAL = "1";
for (const name of ["B2_ENDPOINT", "B2_REGION", "B2_BUCKET", "B2_KEY_ID", "B2_APP_KEY"]) delete process.env[name];

import { Writable } from "node:stream";
import { installFakeSupabase, db, objects } from "./fake-supabase.mjs";

installFakeSupabase();

/* ---------------- 请求 / 响应假对象 ---------------- */

function makeReq(method, path, { headers = {}, body } = {}) {
  // 生产环境挂载在 /api/mb/*，这里把 /api/xxx 改写成 /api/mb/xxx，与线上一致
  const mounted = path.startsWith("/api/mb") ? path : path.replace(/^\/api\//, "/api/mb/");
  const url = new URL("http://site.test" + mounted);
  const buffer = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body);
  const request = {
    method,
    url: url.pathname + url.search,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    // 模拟 Vercel 真实运行时：不填充 query.route，路由只能从 URL 路径解析
    query: {},
    body: buffer
  };
  if (buffer) {
    request[Symbol.asyncIterator] = async function* () { yield buffer; };
  }
  return request;
}

function makeRes() {
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    }
  });
  res.statusCode = 200;
  res.headers = {};
  res.setHeader = (key, value) => {
    res.headers[key.toLowerCase()] = value;
  };
  res.payload = () => {
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      return JSON.parse(text);
    } catch (_) {
      return text;
    }
  };
  res.raw = () => Buffer.concat(chunks);
  return res;
}

const call = async (method, path, options) => {
  const req = makeReq(method, path, options);
  const res = makeRes();
  await handler(req, res);
  return res;
};

/* ---------------- 测试 ---------------- */

const { default: handler } = await import("../api/[...route].js");
let passed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log("  ✓ " + name);
  } else {
    console.error("  ✗ " + name, detail === undefined ? "" : JSON.stringify(detail));
    process.exitCode = 1;
  }
}

console.log("\n[1] 首次启动与管理员");
let response = await call("GET", "/api/session");
check("访客会话返回空用户", response.payload().user === "" && response.payload().storage.writable);
check("内置 admin 已创建", db.mb_users.some(user => user.name === "admin"));
response = await call("POST", "/api/login", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "admin", password: "zzhdzj", device: "test" }) });
const admin = response.payload();
check("admin 用初始密码登录", !!admin.token, admin);

console.log("\n[2] 注册与登录");
response = await call("POST", "/api/register", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "aaa", password: "123456" }) });
check("注册新账号", response.statusCode === 200, response.payload());
response = await call("POST", "/api/login", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "aaa", password: "123456" }) });
const aaa = response.payload();
check("新账号可以登录", !!aaa.token);
response = await call("GET", "/api/session", { headers: { Authorization: `Bearer ${aaa.token}` } });
check("会话带出 profile/admin", response.payload().profile.startsWith("aaa-") && response.payload().admin === false);

console.log("\n[3] 目录与文件");
const auth = { Authorization: `Bearer ${aaa.token}` };
const compact = (await call('GET', '/api/session?view=identity', { headers: auth })).payload();
check('轻量会话保留账号，不查询仪表盘', compact.user === 'aaa' && compact.admin === false && !('storage' in compact) && !('network' in compact));
check('轻量会话访客无身份', (await call('GET', '/api/session?view=identity')).payload().user === '');
response = await call("POST", "/api/mkdir", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/notes" }) });
check("新建文件夹", response.statusCode === 200, response.payload());
response = await call("PUT", "/api/file?path=%2Fusers%2Faaa%2Fhello.txt&create=1", { headers: auth, body: "你好，记忆宝" });
check("创建文本文件", response.statusCode === 200, response.payload());
response = await call("GET", "/api/list?path=%2Fusers%2Faaa&offset=0", { headers: auth });
const listing = response.payload();
check("列出目录（目录在前）", listing.entries[0].name === "notes" && listing.entries[0].directory, listing);
check("文件大小以字符串返回", listing.entries[1].size === String(Buffer.byteLength("你好，记忆宝")), listing.entries[1]);
response = await call("GET", "/api/file?path=%2Fusers%2Faaa%2Fhello.txt", { headers: auth });
check("读取文件正文", response.raw().toString() === "你好，记忆宝");
check("带 x-file-version", !!response.headers["x-file-version"]);
response = await call("GET", "/api/file?path=%2Fusers%2Faaa%2Fhello.txt", { headers: { ...auth, Range: "bytes=0-2" } });
check("Range 返回 206 + 前 3 字节", response.statusCode === 206 && response.raw().length === 3, response.headers);

console.log("\n[4] 权限边界");
response = await call("GET", "/api/list?path=%2Fusers%2Fadmin&offset=0", { headers: auth });
check("普通账号读不到别人的私有目录", response.statusCode === 403, response.payload());
response = await call("GET", "/api/list?path=%2Fshared&offset=0");
check("访客可读共享区", response.statusCode === 200, response.payload());
response = await call("PUT", "/api/file?path=%2Fshared%2Fx.txt&create=1", { headers: auth, body: "x" });
check("普通账号不能往共享区新增", response.statusCode === 403, response.payload());

console.log("\n[5] 编辑独占");
response = await call("POST", "/api/edit", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/hello.txt", key: "a".repeat(32) }) });
check("取得编辑权", response.statusCode === 200, response.payload());
response = await call("PUT", "/api/file?path=%2Fusers%2Faaa%2Fhello.txt", { headers: { ...auth, "x-edit-key": "b".repeat(32) }, body: "改" });
check("错误编辑凭证被拒", response.statusCode === 409, response.payload());
response = await call("PUT", "/api/file?path=%2Fusers%2Faaa%2Fhello.txt", { headers: { ...auth, "x-edit-key": "a".repeat(32) }, body: "改好了" });
check("正确编辑凭证可保存", response.statusCode === 200, response.payload());

console.log("\n[6] 预览令牌与公告");
response = await call("POST", "/api/grant", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/hello.txt" }) });
const grant = response.payload().token;
response = await call("GET", `/api/file?path=%2Fusers%2Faaa%2Fhello.txt&grant=${grant}`);
check("令牌可直接取文件（媒体标签场景）", response.statusCode === 200 && response.raw().toString() === "改好了");
response = await call("GET", "/api/announcement");
check("公告为空时也有 version", response.payload().text === "" && /^[0-9a-f]{64}$/.test(response.payload().version), response.payload());
const editKey = "c".repeat(32);
const adminAuth = { Authorization: `Bearer ${admin.token}` };
await call("POST", "/api/edit", { headers: { ...adminAuth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/admin/announcement.md", key: editKey }) });
response = await call("PUT", "/api/admin/announcement", { headers: { ...adminAuth, "x-edit-key": editKey }, body: "各位要好好学习" });
check("管理员保存公告", response.statusCode === 200, response.payload());
response = await call("GET", "/api/announcement");
check("公告内容可读", response.payload().text === "各位要好好学习");

console.log("\n[6b] 离线网页预览（/site 通道）");
const pageHtml = '<!doctype html><html><meta charset="utf-8"><h1>我的网页</h1><link rel="stylesheet" href="style.css"></html>';
await call("POST", "/api/mkdir", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/site" }) });
response = await call("PUT", "/api/file?path=%2Fusers%2Faaa%2Fsite%2Findex.html&create=1", { headers: auth, body: pageHtml });
check("上传 html 入口页", response.statusCode === 200, response.payload());
await call("PUT", "/api/file?path=%2Fusers%2Faaa%2Fsite%2Fstyle.css&create=1", { headers: auth, body: "h1{color:red}" });
response = await call("POST", "/api/grant", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/site" }) });
const siteToken = response.payload().token;
response = await call("GET", `/api/rawsite?grant=${siteToken}&p=users/aaa/site/index.html`);
check("网页以 text/html 返回", response.statusCode === 200 && /text\/html/.test(response.headers["content-type"] || ""), response.headers);
check("网页内容一字不差", response.raw().toString() === pageHtml);
check("网页带 CSP 沙箱", /sandbox/.test(response.headers["content-security-policy"] || ""), response.headers);
response = await call("GET", `/api/rawsite?grant=${siteToken}&p=users/aaa/site/style.css`);
check("页面里的相对资源也能取到", response.statusCode === 200 && /text\/css/.test(response.headers["content-type"] || ""), response.headers);
response = await call("GET", `/api/rawsite?grant=${siteToken}&p=users/aaa/site`);
check("只给目录时自动补 index.html", response.statusCode === 200 && response.raw().toString() === pageHtml);
response = await call("GET", `/api/rawsite?grant=${siteToken}&p=users/aaa/hello.txt`);
check("越出授权目录被挡在 404", response.statusCode === 404 && /不在本次授权/.test(response.raw().toString()));
response = await call("GET", `/api/rawsite?grant=${"f".repeat(64)}&p=users/aaa/site/index.html`);
check("伪造令牌打不开", response.statusCode === 404);
// 线上真正的入口是 api/rawsite/[...file].js（vercel.json 把 /site/:path* 重写过去）
const { default: siteEntry } = await import("../../api/rawsite/[...file].js");
const entryReq = makeReq("GET", `/api/rawsite/${siteToken}/users/aaa/site/index.html`);
entryReq.query = { file: [siteToken, "users", "aaa", "site", "index.html"] };
const entryRes = makeRes();
await siteEntry(entryReq, entryRes);
const singleAuth = await call('POST', '/api/grant', {headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({path:'/users/aaa/site/index.html'})});
const singleURL = '/api/rawsite?' + new URLSearchParams({grant:singleAuth.payload().token,p:'/users/aaa/site/index.html'});
const singleHead = await call('HEAD', singleURL);
check('单文件预览探测', singleHead.statusCode === 200 && /sandbox/.test(singleHead.headers['content-security-policy']));
check('单文件预览回读', (await call('GET',singleURL)).raw().toString() === pageHtml);
const special = '中文 + 100%25 & #.html';
const specialPath = '/users/aaa/site/' + special;
await call('PUT', '/api/file?path=' + encodeURIComponent(specialPath) + '&create=1', { headers: auth, body: pageHtml });
for (const [label, url, query] of [
  ['原始 URL', `/site/${siteToken}/users/aaa/site/${encodeURIComponent(special)}?v=1`, {}],
  ['重写 URL', `/api/rawsite/${siteToken}/users/aaa/site/${encodeURIComponent(special)}`, {}],
  ['单字符串参数', '/api/rawsite', {file: siteToken + specialPath}],
  ['分段参数', '/api/rawsite', {file: [siteToken, ...specialPath.slice(1).split('/')]}]
]) {
  const request = makeReq('GET', url), result = makeRes();
  request.url = url; // 此入口独立于 /api/mb，撤销 makeReq 的默认挂载。
  request.query = query;
  await siteEntry(request, result);
  check('网页特殊文件名：' + label, result.statusCode === 200 && result.raw().toString() === pageHtml);
}
const assetReq = makeReq('GET', `/site/${siteToken}/users/aaa/site/style.css`), assetRes = makeRes();
assetReq.headers.origin = 'null';
await siteEntry(assetReq, assetRes);
check('沙箱可加载相对资源', assetRes.statusCode === 200 && assetRes.headers['access-control-allow-origin'] === 'null');
check("线上入口 /site/:path* 能取到网页", entryRes.statusCode === 200 && entryRes.raw().toString() === pageHtml);

console.log("\n[6c] yjy币签到系统");
delete process.env.MB_ENABLE_CHECKIN;
for (const [method, path] of [["GET", "/api/checkin"], ["POST", "/api/checkin"], ["POST", "/api/checkin/bonus"], ["POST", "/api/checkin/suggestion"], ["POST", "/api/deep?__p=checkin/bonus"]]) {
  const closed = await call(method, path, { headers: auth });
  check("关闭签到：" + method + " " + path, closed.statusCode === 410);
}
process.env.MB_ENABLE_CHECKIN = "1";
const todayCN = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const yesterdayCN = () => new Date(Date.now() + 8 * 3600e3 - 86400000).toISOString().slice(0, 10);
const postJson = (path, payload, headers = auth) => call("POST", path, { headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
function solveSequence(seq) {
  const d = seq[1] - seq[0];
  if (seq[2] - seq[1] === d && seq[3] - seq[2] === d) return seq[3] + d;
  const r = seq[1] / seq[0];
  if (seq[2] === seq[1] * r && seq[3] === seq[2] * r) return seq[3] * r;
  if (seq[2] === seq[0] + seq[1] && seq[3] === seq[1] + seq[2]) return seq[2] + seq[3];
  const root = Math.round(Math.sqrt(seq[3]));
  return (root + 1) ** 2;
}
const aaaProfile = (await call("GET", "/api/session", { headers: auth })).payload().profile;
const walletKey = `yjy:wallet:${aaaProfile}`;
const metaRow = () => db.mb_meta.find(row => row.k === walletKey);
const wall = () => metaRow()?.v;
const patchWall = patch => { const row = metaRow(); if (row) Object.assign(row.v, patch); };
response = await call("GET", "/api/checkin");
check("未登录看不到签到", response.statusCode === 401, response.payload());
response = await call("GET", "/api/checkin", { headers: auth });
check("新账号初始 5 yjy币", response.statusCode === 200 && response.payload().balance === 5 && response.payload().coin === "yjy币", response.payload());
response = await postJson("/api/checkin", {});
check("首次签到奖励 1 yjy币", response.statusCode === 200 && response.payload().reward === 1 && response.payload().balance === 6 && response.payload().streak === 1, response.payload());
response = await postJson("/api/checkin", {});
check("同一天再签不加币", response.payload().already === true && response.payload().balance === 6, response.payload());
response = await postJson("/api/checkin/bonus", { answer: -999 });
check("益智题答错不给币", response.statusCode === 400 && response.payload().balance === undefined, response.payload());
const rightAnswer = solveSequence(response.statusCode === 400 ? (await call("GET", "/api/checkin", { headers: auth })).payload().puzzle.seq : []);
response = await postJson("/api/checkin/bonus", { answer: rightAnswer });
check("益智题答对奖励 2 yjy币", response.statusCode === 200 && response.payload().reward === 2 && response.payload().balance === 8, response.payload());
response = await postJson("/api/checkin/bonus", { answer: rightAnswer });
check("益智题一天只能领一次", response.payload().already === true && response.payload().balance === 8, response.payload());
patchWall({ last_day: yesterdayCN(), streak: 1 });
response = await postJson("/api/checkin", {});
check("连续第 2 天奖励 2 yjy币", response.payload().streak === 2 && response.payload().reward === 2, response.payload());
patchWall({ last_day: yesterdayCN(), streak: 4, bonus_day: "" });
response = await postJson("/api/checkin", {});
check("连续第 5 天奖励 4 yjy币", response.payload().streak === 5 && response.payload().reward === 4 && response.payload().balance === 14, response.payload());
response = await postJson("/api/checkin/suggestion", { text: "太短了" });
check("建议不足 50 字被拒", response.statusCode === 400, response.payload());
response = await postJson("/api/checkin/suggestion", { text: "这是一个足够长的建议".repeat(8) });
check("50 字以上建议奖励 5 yjy币", response.statusCode === 200 && response.payload().reward === 5 && response.payload().balance === 19, response.payload());
check("建议正文落库", (wall()?.suggestions || []).some(row => row.text.length >= 50));
response = await postJson("/api/checkin/suggestion", { text: "这是一个足够长的建议".repeat(8) });
check("每周建议奖励只能领一次", response.statusCode === 409, response.payload());
check("签到流水记账", (wall()?.logs || []).length >= 5);
check("账本走 mb_meta 无需新表", db.mb_meta.some(row => row.k === walletKey));
delete process.env.MB_ENABLE_CHECKIN;

console.log("\n[7] 聊天");
response = await call("GET", "/api/chat?peer=group", { headers: auth });
check("全员群初始可发消息", response.payload().canSend === true && response.payload().messages.length === 0);
response = await call("POST", "/api/chat", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ action: "send", peer: "group", text: "第一条", nonce: "1".repeat(32) }) });
check("发送群消息", response.payload().id === 1, response.payload());
response = await call("POST", "/api/chat", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ action: "send", peer: "group", text: "第一条", nonce: "1".repeat(32) }) });
check("同一 nonce 重发幂等", response.payload().id === 1);
response = await call("POST", "/api/chat", { headers: { ...adminAuth, "Content-Type": "application/json" }, body: JSON.stringify({ action: "send", peer: "group", text: "欢迎", nonce: "2".repeat(32) }) });
check("管理员消息成为第 2 条", response.payload().id === 2);
response = await call("GET", "/api/chat?peer=group", { headers: auth });
check("拉取消息带 displayName/ageSeconds", response.payload().messages[1].displayName === "admin" && typeof response.payload().messages[1].ageSeconds === "number", response.payload().messages[1]);
response = await call("POST", "/api/chat", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ action: "recall", peer: "group", id: 1 }) });
check("撤回自己的消息", response.statusCode === 200, response.payload());
response = await call("GET", "/api/chat?peer=group", { headers: auth });
check("撤回后正文变成提示", response.payload().messages[0].recalled === true && response.payload().messages[0].text === "消息已撤回", response.payload().messages[0]);
response = await call("GET", "/api/chat/summary", { headers: auth });
check("会话列表含全员大群", response.payload().rooms.some(room => room.peer === "group"), response.payload());
check("通讯录能看到 admin", response.payload().contacts.some(contact => contact.user === "admin"));

console.log("\n[8] 复制与分享");
response = await call("POST", "/api/transfers", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "share", peer: "group", path: "/users/aaa/hello.txt", nonce: "3".repeat(32) }) });
check("分享文件到群（返回 done）", response.payload().done === true, response.payload());
response = await call("POST", "/api/transfers", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "copy", path: "/users/aaa/hello.txt", folder: "/users/aaa/notes", nonce: "4".repeat(32) }) });
check("复制到子目录", response.payload().target === "/users/aaa/notes/hello.txt", response.payload());
response = await call("POST", "/api/transfers", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "copy", path: "/users/aaa/hello.txt", folder: "/users/aaa/notes", nonce: "5".repeat(32) }) });
check("同名冲突提示", response.payload().error === "目标已存在", response.payload());
response = await call("POST", "/api/transfers", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "copy", path: "/users/aaa/hello.txt", folder: "/users/aaa/notes", nonce: "6".repeat(32), conflict: "copy" }) });
check("创建副本改名", response.payload().target === "/users/aaa/notes/hello (2).txt", response.payload());

console.log("\n[9] 设置 / 索引 / 维护后台");
response = await call("POST", "/api/settings", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ book: { path: "/users/aaa/hello.txt", type: "txt", page: 3 } }) });
check("保存阅读进度", response.statusCode === 200);
response = await call("GET", "/api/settings", { headers: auth });
check("读回设置", response.payload().books?.[0]?.page === 3, response.payload());
response = await call("PUT", "/api/reader-index?path=%2Fusers%2Faaa%2Fhello.txt", { headers: auth, body: JSON.stringify({ version: "v1", type: "txt", index: [1, 2, 3] }) });
check("保存分页索引", response.statusCode === 200, response.payload());
response = await call("GET", "/api/reader-index?path=%2Fusers%2Faaa%2Fhello.txt", { headers: auth });
check("读回分页索引", response.payload().version === "v1" && response.payload().index.length === 3, response.payload());
response = await call("GET", "/api/admin/status", { headers: adminAuth });
check("管理员状态含用户与存储", response.payload().users.length === 2 && response.payload().storage.total > 0, response.payload());
response = await call("GET", "/api/admin/status", { headers: auth });
check("普通账号进不了后台", response.statusCode === 403);
for (const headers of [auth, adminAuth]) {
  response = await call("GET", "/api/admin/owner", { headers });
  check("非站长不能读取站长中心", response.statusCode === 403);
}
const member = db.mb_users.find(u => u.name === "aaa");
const previousAdmin = member.admin;
const sessionRow = db.mb_sessions.find(s => s.name === member.name);
const originalName = member.name;
member.name = sessionRow.name = "qwwq";
member.admin = false;
response = await call("GET", "/api/admin/owner", { headers: auth });
check("同名没有数据库授权不能成为站长", response.statusCode === 403);
member.admin = true;
response = await call("GET", "/api/admin/owner", { headers: auth });
check("绑定后站长拥有管理和高级权限", response.statusCode === 200 && response.payload().users.some(u => u.owner && u.admin && u.advanced && !u.profile));
check("旧管理员的列表角色同步降为普通用户", response.payload().users.some(u => u.name === 'admin' && !u.admin && !u.advanced));
response = await call('GET', '/api/admin/status', {headers:adminAuth});
check('旧管理员的现有登录也不再有后台权限', response.statusCode === 403);
const submitScore = (score,headers=auth) => call('POST','/api/game-scores',{headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({game:'life-restart',score,age:80,judge:'测试'})});
const ranks = async () => (await call('GET','/api/game-scores?game=life-restart&limit=50',{headers:auth})).payload();
check('模拟器空榜',(await ranks()).list?.length===0);
check('模拟器游客不能提交',(await submitScore(100,{})).statusCode===401);
check('模拟器首次上传',(await submitScore(100)).payload().rank===1);
check('模拟器低分不覆盖',(await submitScore(90)).payload().best===100);
check('模拟器第二人上榜',(await submitScore(110,adminAuth)).payload().rank===1);
check('模拟器刷新最高分',(await submitScore(120)).payload().updated===true);
const board=await ranks();
check('模拟器排序与本人高亮',board.list?.length===2 && board.list[0].score===120 && board.mine.name===board.me && board.list[1].score===110);
const manageMember = (body,headers=auth) => call('POST','/api/admin/member',{headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
const testLimits={action:'limits',name:'admin',space:8,chat:0,image:0};
check('非站长不可配置额度',(await manageMember(testLimits,adminAuth)).statusCode===403);
check('非站长不可读姓名或文件',(await call('GET','/api/admin/member?name=qwwq',{headers:adminAuth})).statusCode===403);
check('站长防自封',(await manageMember({name:'qwwq',action:'ban',confirm:'qwwq'})).statusCode===403);
check('负额度拒绝',(await manageMember({...testLimits,space:-1})).statusCode===400);
check('站长配置个人额度',(await manageMember(testLimits)).statusCode===200);
const md=await call('GET','/api/admin/member?name=admin',{headers:auth});
check('仅返回目标个人目录与配额',md.statusCode===200 && md.payload().policy.space===8 && md.payload().files.some(f=>f.path==='announcement.md') && !md.payload().hash && !md.payload().profile);
const {take}=await import('../lib/member.js');
for(const kind of ['image','chat'])check(kind+' 零额度立即拒绝',!(await take({name:'admin',profile:'test'},kind)).ok);
check('发出活跃心跳',(await call('POST','/api/presence',{headers:{...auth,'Content-Type':'application/json'},body:'{}'})).statusCode===200);
check('未封禁不可直接删除',(await call('POST','/api/admin/delete-user',{headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({name:'aaa',confirm:'aaa'})})).statusCode===409);
db.mb_meta.splice(db.mb_meta.findIndex(r=>r.k==='member2:limits:admin'),1);
const fixtureName='role_test';
db.mb_users.push({name:fixtureName,profile:'role-test-profile',real_name:'测试姓名',admin:false,disabled:false});
const fixtureAction=action=>manageMember({name:fixtureName,confirm:fixtureName,action});
check('测试成员登记姓名仅站长详情提供',(await call('GET','/api/admin/member?name='+fixtureName,{headers:auth})).payload().realName==='测试姓名');
check('封禁测试成员',(await fixtureAction('ban')).statusCode===200 && db.mb_users.find(u=>u.name===fixtureName).disabled);
check('解封测试成员',(await fixtureAction('unban')).statusCode===200 && !db.mb_users.find(u=>u.name===fixtureName).disabled);
await fixtureAction('ban');
const removeTest=await call('POST','/api/admin/delete-user',{headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({name:fixtureName,confirm:fixtureName})});
check('已封禁且确认名称才删除测试账号',removeTest.statusCode===200 && !db.mb_users.some(u=>u.name===fixtureName));
member.name = sessionRow.name = originalName;
member.admin = previousAdmin;
response = await call("GET", "/api/admin/usage", { headers: adminAuth });
check("用量按目录汇总", Array.isArray(response.payload().groups), response.payload());
response = await call("GET", "/api/admin/logs", { headers: adminAuth });
check("日志列表非空", response.payload().entries.length > 0, response.payload());

console.log("\n[10] 删除与改名");
response = await call("POST", "/api/move", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/hello.txt", to: "/users/aaa/notes/moved.txt" }) });
check("移动文件", response.statusCode === 200, response.payload());
response = await call("POST", "/api/delete", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/notes" }) });
check("删除整个目录", response.statusCode === 200, response.payload());
check("对象存储已同步删除", ![...objects.keys()].some(key => key.startsWith("users/aaa/notes")));

console.log("\n[11] 大文件直传");
const bigBody = Buffer.alloc(6 * 1024 * 1024, 7);
response = await call("POST", "/api/upload/sign", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/big.bin", create: true, size: bigBody.length }) });
const ticket = response.payload();
check("拿到直传凭证", response.statusCode === 200 && String(ticket.upload).startsWith("/api/mb/upload/local"), ticket);
check("凭证带临时 token", /\?token=[0-9a-f]{32}/.test(ticket.upload || ""), ticket);
response = await call("PUT", ticket.upload.replace("/api/mb", "/api"), { headers: { ...auth, "Content-Type": "application/octet-stream" }, body: bigBody });
check("浏览器直传写入对象存储", response.statusCode === 200, response.payload());
check("对象确实落在存储里", [...objects.values()].some(value => value.length === bigBody.length));
response = await call("POST", "/api/upload/commit", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/big.bin", create: true, size: bigBody.length, ticket: ticket.ticket }) });
check("登记文件大小", response.statusCode === 200 && db.mb_files.some(row => row.path === "/users/aaa/big.bin" && Number(row.size) === bigBody.length), response.payload());
response = await call("GET", "/api/list?path=%2Fusers%2Faaa&offset=0", { headers: auth });
check("列表里能看到大文件", response.payload().entries.some(entry => entry.name === "big.bin" && entry.size === String(bigBody.length)), response.payload());
response = await call("POST", "/api/upload/sign", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/big.bin", create: true, size: 10 }) });
check("已存在的文件不给直传凭证", response.statusCode === 409, response.payload());
response = await call("POST", "/api/upload/sign", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/too.bin", create: true, size: 200 * 1024 * 1024 }) });
check("超出单文件上限直接拒绝", response.statusCode === 413, response.payload());
response = await call("POST", "/api/upload/commit", { headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/ghost.bin", create: true, size: 100 }) });
check("没上传就登记会失败", response.statusCode === 400, response.payload());
response = await call("POST", "/api/upload/sign", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/aaa/anon.bin", create: true, size: 10 }) });
check("未登录不给直传凭证", response.statusCode === 401, response.payload());

console.log("\n[12] 用户扩展信息 / 偏好 / 密钥 / 配额");
response = await call("POST", "/api/register", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "bbb", password: "123456", realName: "李小明", gender: "女" }) });
check("注册时收真实姓名与性别", response.statusCode === 200, response.payload());
response = await call("POST", "/api/login", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "bbb", password: "123456" }) });
const bbb = response.payload();
const bbbAuth = { Authorization: `Bearer ${bbb.token}` };
response = await call("GET", "/api/session", { headers: bbbAuth });
check("会话带出真实姓名与性别", response.payload().realName === "李小明" && response.payload().gender === "女", response.payload());
response = await call("GET", "/api/users", { headers: bbbAuth });
check("用户列表不含真实姓名", response.statusCode === 200 && response.payload().users.some(user => user.name === "bbb" && user.realName === undefined), response.payload());
response = await call("POST", "/api/profile", { headers: { ...bbbAuth, "Content-Type": "application/json" }, body: JSON.stringify({ bio: "普通用户", gender: "男" }) });
check("修改个人资料", response.statusCode === 200);
response = await call("GET", "/api/users", { headers: bbbAuth });
check("列表里能看到签名", response.payload().users.find(user => user.name === "bbb")?.bio === "普通用户");
response = await call("POST", "/api/prefs", { headers: { ...bbbAuth, "Content-Type": "application/json" }, body: JSON.stringify({ k: "home", v: { modules: { quote: true }, city: "杭州" } }) });
check("保存用户偏好", response.statusCode === 200, response.payload());
response = await call("GET", "/api/prefs?key=home", { headers: bbbAuth });
check("读回用户偏好", response.payload().city === "杭州", response.payload());
response = await call("GET", "/api/prefs?key=home", { headers: auth });
check("别人的偏好读不到", !response.payload().city, response.payload());
process.env.MB_SECRET_KEY = "test-master-secret-0123456789";
response = await call("POST", "/api/secret", { headers: { ...bbbAuth, "Content-Type": "application/json" }, body: JSON.stringify({ key: "AIzaSy-test-key", provider: "https://generativelanguage.googleapis.com/v1beta/openai" }) });
check("保存自带密钥（只回状态）", response.statusCode === 200 && response.payload().has === true && response.payload().secret === undefined, response.payload());
const { getSecret } = await import("../lib/secrets.js");
const storedRow = db.mb_secrets.find(row => row.name === "bbb");
check("库里存的是密文", !!storedRow && !String(storedRow.secret).includes("AIzaSy-test-key") && (await getSecret("bbb")).secret === "AIzaSy-test-key");
response = await call("GET", "/api/usage/me", { headers: bbbAuth });
check("用量接口返回个人与公共空间", response.statusCode === 200 && response.payload().user.quota > 0 && response.payload().shared.quota > 0, response.payload());
response = await call("POST", "/api/upload/sign", { headers: { ...bbbAuth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/users/bbb/movie.mp4", create: true, size: 100 }) });
check("普通用户上传视频被拒绝", response.statusCode === 403, response.payload());
response = await call("POST", "/api/upload/sign", { headers: { ...adminAuth, "Content-Type": "application/json" }, body: JSON.stringify({ path: "/shared/movie.mp4", create: true, size: 100 }) });
check("管理员可以传视频", response.statusCode === 200, response.payload());

console.log("\n[13] 澪的私有笔记归档");
const mioFolder = "/users/bbb/角色笔记", mioPath = mioFolder + "/英语续写.jpg";
response = await call("POST", "/api/mkdir", { headers: { ...bbbAuth, "Content-Type": "application/json" }, body: JSON.stringify({ path: mioFolder }) });
check("本人可创建角色笔记目录", response.statusCode === 200, response.payload());
const mioFile = "/api/file?path=" + encodeURIComponent(mioPath);
response = await call("PUT", mioFile + "&create=1", { headers: bbbAuth, body: "fixture" });
check("本人可写入角色笔记", response.statusCode === 200, response.payload());
const mioList = "/api/list?path=" + encodeURIComponent(mioFolder);
response = await call("GET", mioList, { headers: bbbAuth });
check("本人可列出已归档笔记", response.statusCode === 200 && response.payload().entries.some(x => x.name === "英语续写.jpg"));
response = await call("GET", mioFile, { headers: bbbAuth });
check("本人读取笔记为 JPEG 且禁止缓存", response.statusCode === 200 && response.headers["content-type"] === "image/jpeg" && response.headers["cache-control"] === "no-store", response.headers);
response = await call("GET", mioFile);
check("匿名不能读取角色笔记", response.statusCode === 403);
response = await call("GET", mioFile, { headers: auth });
check("其他普通账号不能读取角色笔记", response.statusCode === 403);
response = await call("GET", mioList, { headers: auth });
check("其他普通账号不能列出角色笔记", response.statusCode === 403);

console.log(`\n通过 ${passed} 项检查${process.exitCode ? "，存在失败" : ""}\n`);
