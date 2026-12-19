/* ============================================================
   游戏云存档 API（卡牌冒险者·续 cav2 等游戏共用）

   协议与原 maougame.com 的 gamecloud 完全兼容：
   - POST /api/gamecloud/login  {username, pwd, gid}     → {code:1} 并种 cav2_token cookie
   - POST /api/gamecloud/save   {type, save, gid}        → {code:1, data:"保存成功"}
   - POST /api/gamecloud/get    {type, gid}              → {code:1, data:<存档串>} 或 {code:0, data:""}
   - POST/GET /api/gamecloud/logout                      → {code:1} 并清 cookie

   登录复用记忆宝账号（mb_users / auth.login），存档按
   (name, gid, type) 存 mb_game_saves，仅服务端 service_role 可访问。
   vercel.json 里把 /api/gamecloud/:action rewrite 到本函数（?__p=action），
   只占一个函数名额。
   ============================================================ */

import { json, fail, readBody } from "../../memory-box/lib/http.js";
import { select, insert, remove } from "../../memory-box/lib/supa.js";
import * as auth from "../../memory-box/lib/auth.js";

const COOKIE = "cav2_token";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 天

function cookieToken(req) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === COOKIE) return rest.join("=");
  }
  return "";
}

/** cookie 会话 → 用户名；无效返回 null */
async function cookieUser(req) {
  const token = cookieToken(req);
  if (!/^[0-9a-f]{64}$/i.test(token)) return null;
  const rows = await select("mb_sessions", `token=eq.${token}&select=token,name`);
  const session = rows?.[0];
  if (!session) return null;
  const user = await auth.getUser(session.name);
  if (!user || user.disabled) return null;
  return { name: user.name, token };
}

/** 游戏端是 jQuery 表单提交（application/x-www-form-urlencoded） */
async function form(req) {
  const buffer = await readBody(req, 2 * 1024 * 1024);
  const params = new URLSearchParams(buffer.toString("utf8"));
  const get = key => (params.get(key) || "").trim();
  return {
    username: get("username"),
    pwd: params.get("pwd") || "",
    type: get("type"),
    gid: get("gid") || "cav2",
    save: params.get("save") || ""
  };
}

function setCookie(res, value, maxAge) {
  res.setHeader("Set-Cookie",
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, "http://local");
    const action = url.searchParams.get("__p") || "";
    if (!action) return json(res, { ok: true, service: "gamecloud" });

    if (action === 'arena') {
      if (req.method !== 'POST') return fail(res,405,'请使用 POST');
      res.setHeader('Cache-Control','no-store');
      const user = await auth.identity(req);
      if (!user || user.disabled) return fail(res,401,'请登录小站');
      const gid='arena-v3', type='main', name=user.name;
      const filter=`name=eq.${encodeURIComponent(name)}&gid=eq.${gid}&type=eq.${type}`;
      let body;
      try { body=JSON.parse((await readBody(req, 1800000)).toString('utf8')); }
      catch { return fail(res,400,'存档格式错误或过大'); }
      if (body?.op==='load') {
        const rows=await select('mb_game_saves',filter+'&select=save&limit=1');
        return json(res,{name,slot:rows[0]?JSON.parse(rows[0].save):null});
      }
      if(body?.op!=='save'||body.owner!==name||!Array.isArray(body.data?.library)||!Array.isArray(body.data?.history))return fail(res,400,'账号或存档不匹配');
      const stamp=new Date().toISOString();
      const save=JSON.stringify({stamp,data:body.data});
      if(save.length>1500000)return fail(res,413,'存档过大');
      if(body.base===null){
        await insert('mb_game_saves',{name,gid,type,save,updated_at:stamp},{prefer:'return=minimal'});
      }else{
        const {update}=await import('../../memory-box/lib/supa.js');
        if(typeof body.base!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(body.base))return fail(res,400,'版本无效');
        const changed=await update('mb_game_saves',filter+'&updated_at=eq.'+encodeURIComponent(body.base)+'&select=id',{save,updated_at:stamp},{prefer:'return=representation'});
        if(!changed?.length)return fail(res,409,'另一设备已更新，请刷新');
      }
      return json(res,{name,stamp});
    }
    /* ---------------- 登录：用小站账号密码 ---------------- */
    if (action === "login") {
      const { username, pwd } = await form(req);
      if (!username || !pwd) return json(res, { code: 0, data: "请输入账号和密码" });
      const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      const session = await auth.login(username, pwd, ip, "cav2-游戏云存档");
      if (!session) return json(res, { code: 0, data: "账号或密码错误" });
      setCookie(res, session.token, COOKIE_MAX_AGE);
      return json(res, { code: 1, data: "登录成功" });
    }

    /* ---------------- 注销 ---------------- */
    if (action === "logout") {
      const token = cookieToken(req);
      if (token) await auth.logout(token);
      setCookie(res, "", 0);
      return json(res, { code: 1, data: "注销成功" });
    }

    /* ---------------- 存 / 读档：必须已登录 ---------------- */
    const who = await cookieUser(req);
    if (!who) return json(res, { code: 0, data: "未登录或登录已过期" });

    if (action === "save") {
      const { type, gid, save } = await form(req);
      if (!type || !save) return json(res, { code: 0, data: "存档内容为空" });
      if (type.length > 40 || save.length > 1500000) {
        return json(res, { code: 0, data: "存档超出大小限制" });
      }
      const query = `name=eq.${encodeURIComponent(who.name)}&gid=eq.${encodeURIComponent(gid)}&type=eq.${encodeURIComponent(type)}`;
      const rows = await select("mb_game_saves", `${query}&select=id`);
      if (rows?.length) {
        await remove("mb_game_saves", `id=eq.${rows[0].id}`);
      }
      await insert("mb_game_saves", {
        name: who.name, gid, type, save: save.slice(0, 1500000)
      }, { prefer: "return=minimal" });
      return json(res, { code: 1, data: "保存成功" });
    }

    if (action === "get") {
      const { type, gid } = await form(req);
      if (!type) return json(res, { code: 0, data: "" });
      const query = `name=eq.${encodeURIComponent(who.name)}&gid=eq.${encodeURIComponent(gid)}&type=eq.${encodeURIComponent(type)}&select=save&order=updated_at.desc&limit=1`;
      const rows = await select("mb_game_saves", query);
      const data = rows?.[0]?.save || "";
      return json(res, data ? { code: 1, data } : { code: 0, data: "" });
    }

    return fail(res, 404, "未知操作");
  } catch (error) {
    console.error("[gamecloud]", error);
    return fail(res, error.status || 500, error.message || "服务器内部错误");
  }
}
