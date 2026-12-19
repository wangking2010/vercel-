import { randomUUID } from "node:crypto";
import { identity } from "../../memory-box/lib/auth.js";
import { insert, select, remove } from "../../memory-box/lib/supa.js";
import { encrypt, decrypt } from "../../memory-box/lib/secrets.js";
import { aiFetch } from "./access.js";

const PREFIX = "ai-shared-source:";
const ID = /^[0-9a-f-]{36}$/;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const owner = user => user?.name === "qwwq" && user.admin === true;
const keyFilter = id => `k=eq.${PREFIX}${id}`;
const publicSource = v => ({ id: v.id, label: v.label, models: v.models });

async function rows() {
  const data = await select("mb_meta", `k=like.${PREFIX}*&select=v&order=k.asc&limit=50`);
  return (data || []).map(row => row.v).filter(v => v && ID.test(v.id) && Array.isArray(v.models));
}

function normalizeBase(input) {
  let url;
  try { url = new URL(input); } catch { fail(400, "请输入有效的 HTTPS 接口地址。"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || input.length > 500) fail(400, "接口地址必须是无凭据、参数或片段的 HTTPS URL。");
  return url.href.replace(/\/+$/, "");
}

async function listModels(base, key) {
  try {
    const response = await aiFetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(); }
    const { data } = await response.json();
    if (!Array.isArray(data)) throw new Error();
    return [...new Set(data.map(model => model?.id).filter(id => typeof id === "string" && id.length > 0 && id.length <= 200 && !/[\x00-\x1f\x7f]/.test(id)))].sort((a, b) => a.localeCompare(b));
  } catch { fail(502, "模型列表读取失败，请检查接口地址、密钥及该服务是否支持 /models。"); }
}

export async function sharedModel(user, sourceId, model) {
  if (typeof sourceId !== "string" || !ID.test(sourceId) || typeof model !== "string") fail(400, "请选择模型。");
  const result = await select("mb_meta", `${keyFilter(sourceId)}&select=v`);
  const item = result?.[0]?.v;
  if (!item || !Array.isArray(item.models) || !item.models.includes(model)) fail(404, "该模型已下架，请刷新模型列表。");
  return { apiKey: decrypt(item.secret), baseURL: item.base, requested: model, user };
}

export async function sharedCatalog(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    const user = await identity(req).catch(() => null);
    if (!user) fail(401, "请先登录后查看模型。");
    if (req.method === "GET") {
      const sources = await rows();
      return res.status(200).json({ owner: owner(user), sources: sources.map(v => owner(user) ? { ...publicSource(v), base: v.base } : publicSource(v)) });
    }
    if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); fail(405, "不支持此请求方式。"); }
    if (!owner(user)) fail(403, "只有管理员 qwwq 可以管理共享模型。");
    let body = req.body;
    if (typeof body === "string" || Buffer.isBuffer(body)) {
      try { body = JSON.parse(body.toString()); } catch { fail(400, "配置必须是有效的 JSON。"); }
    }
    const { action, id } = body || {};
    if (action !== "add" && ((action !== "refresh" && action !== "remove") || typeof id !== "string" || !ID.test(id))) fail(400, "配置操作无效。");
    if (action === "remove") {
      await remove("mb_meta", keyFilter(id));
      return res.status(200).json({ ok: true });
    }
    let item, key;
    if (action === "add") {
      if ((await rows()).length >= 50) fail(409, "已达到 50 个模型来源的上限。");
      const label = typeof body.label === "string" ? body.label.trim() : "";
      key = typeof body.key === "string" ? body.key.trim() : "";
      if (!label || label.length > 60 || !key || key.length > 4096 || /[^\x21-\x7e]/.test(key) || typeof body.base !== "string") fail(400, "请填写有效的名称、接口地址和密钥。");
      item = { id: randomUUID(), label, base: normalizeBase(body.base.trim()), secret: encrypt(key) };
    } else {
      const current = await select("mb_meta", `${keyFilter(id)}&select=v`);
      item = current?.[0]?.v;
      if (!item) fail(404, "模型来源不存在。");
      key = decrypt(item.secret);
    }
    item.models = await listModels(item.base, key);
    if (!item.models.length) fail(422, "该密钥没有返回任何可选择的模型。");
    if (action === "refresh") {
      // PATCH 不会在另一个管理员窗口刚删除配置后把它重新创建。
      const { update } = await import("../../memory-box/lib/supa.js");
      await update("mb_meta", keyFilter(item.id), { v: item }, { prefer: "return=minimal" });
    } else {
      await insert("mb_meta", { k: PREFIX + item.id, v: item }, { prefer: "return=minimal" });
    }
    return res.status(200).json({ source: publicSource(item) });
  } catch (err) {
    const code = [400, 401, 403, 404, 405, 409, 422, 502].includes(err.status) ? err.status : 500;
    // 数据库错误可能包含内部查询细节，不回传给客户端。
    return res.status(code).json({ error: err.status === code && !err.detail ? err.message : "模型配置服务暂时不可用。" });
  }
}
