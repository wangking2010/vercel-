import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { insert, select, remove } from '../../memory-box/lib/supa.js';
import { identity } from '../../memory-box/lib/auth.js';
import { resolvePrice, chargeRule, normalizeRule, ruleKey, parseRuleKey, rulePattern, catalog, meta as catalogMeta, fxRate } from './pricing.js';

const prefix = 'chatmeter:v1:';
const profileKey = user => Buffer.from(user.profile).toString('hex');
const isAdmin = user => user?.name === 'qwwq' && user.admin === true;

/** 兼容旧签名：config 为旧 JSON 字符串（CNY/1M）。新代码优先用 priceFor。 */
export function charge(usage, channel, model, config = process.env.AI_PRICES_CNY) {
  let overrides = {};
  try { overrides = JSON.parse(config) || {}; } catch { overrides = {}; }
  if (typeof overrides !== 'object' || Array.isArray(overrides)) overrides = {};
  const rule = resolvePrice(channel, model, { overrides, env: {} });
  const cost = chargeRule(usage, rule);
  return { ...cost, rates: rule ? { input: rule.input, output: rule.output, cached: rule.cached } : undefined };
}

/** 加载站长自定义价格规则（mb_meta），返回可直接传给 resolvePrice 的 overrides。 */
export async function loadRules(read = select) {
  const rows = await read('mb_meta', `k=like.${rulePattern}&select=k,v&limit=500`);
  const overrides = {};
  for (const row of rows || []) {
    const parsed = parseRuleKey(row.k);
    const rule = normalizeRule(row.v);
    if (parsed && rule) overrides[`${parsed.channel}:${parsed.model}`] = rule;
  }
  return overrides;
}

/** 站长价格规则增删改，仅站长可用。 */
export async function pricesPage(req, res, params, auth = identity, read = select, write = insert, del = remove) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const user = await auth(req);
    if (!user?.profile) return res.status(401).json({ error: '请登录' });
    if (!isAdmin(user)) return res.status(403).json({ error: '仅站长可管理价格' });
    if (req.method === 'GET') {
      const overrides = await loadRules(read);
      return res.status(200).json({ meta: catalogMeta, builtin: catalog, overrides, fx: fxRate() });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: '仅支持读取或保存' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const channel = String(body.channel || '').trim().slice(0, 40);
    const model = String(body.model || '').trim().slice(0, 200);
    if (!/^[a-z0-9*_-]+$/i.test(channel) || !model) return res.status(400).json({ error: '渠道或模型不合法' });
    const key = ruleKey(channel, model);
    if (body.op === 'delete') {
      await del('mb_meta', `k=eq.${key}`);
      return res.status(200).json({ ok: true, deleted: key });
    }
    const rule = normalizeRule(body.rule);
    if (!rule) return res.status(400).json({ error: '价格规则不合法：需非负的 input、output 单价（每百万 token）' });
    await write('mb_meta', { k: key, v: rule });
    return res.status(200).json({ ok: true, key, rule });
  } catch { return res.status(503).json({ error: '价格服务暂不可用' }); }
}

// Observe upstream bytes without rebuilding or buffering the response body.
export function meter(access, model, save = insert) {
  const decoder = new StringDecoder('utf8');
  const start = Date.now(), id = randomUUID(), requestId = access.requestId ?? randomUUID();
  const cap = 262144;
  let pending = '', data = '', skipLine = false, badEvent = false, afterCR = false;
  let usage, actual, eventName, failed = false, ended = false, written = false;
  const modelName = s => typeof s === 'string' && /^[\p{L}\p{N}._:/@+-]{1,200}$/u.test(s) && !(access.apiKey && s.includes(access.apiKey)) ? s : null;
  function event() {
    if (!badEvent) {
      if (eventName === 'error') failed = true;
      if (data.trim() === '[DONE]') ended = true;
      else if (data) {
        try {
          const obj = JSON.parse(data);
          if (obj?.usage && typeof obj.usage === 'object') usage = obj.usage;
          actual = modelName(obj?.model) ?? actual;
          if (obj?.error) failed = true;
          if (obj?.choices?.[0]?.finish_reason) ended = true;
        } catch { /* Non-JSON keepalives or malformed events. */ }
      }
    }
    data = ''; eventName = ''; badEvent = false;
  }
  function line(s) {
    if (skipLine) { badEvent = true; skipLine = false; return; }
    if (!s) return event();
    if (badEvent) return;
    if (s.startsWith('event:')) eventName = s.slice(6).trim();
    if (!s.startsWith('data:')) return;
    if (data.length + s.length > cap) { badEvent = true; data = ''; return; }
    const value = s.slice(5).replace(/^ /, '');
    data = data ? data + '\n' + value : value;
  }
  function feedText(text) {
    if (!text) return;
    if (afterCR && text.startsWith('\n')) text = text.slice(1);
    afterCR = text.endsWith('\r');
    if (!text) return;
    const lines = text.split(/\r\n|[\r\n]/);
    const tail = lines.pop();
    for (const part of lines) {
      if (pending.length + part.length > cap) skipLine = true;
      line(skipLine ? '' : pending + part); pending = '';
    }
    if (!skipLine) {
      if (pending.length + tail.length > cap) { pending = ''; skipLine = true; }
      else pending += tail;
    }
  }
  return {
    feed(bytes) { if (!written) feedText(decoder.write(Buffer.from(bytes))); },
    async finish(status) {
      if (written) return;
      written = true;
      feedText(decoder.end());
      if (pending || skipLine) line(pending);
      event();
      const { user, channel } = access;
      const attempted = modelName(model), requested = modelName(access.requested || model);
      const effectiveModel = actual ?? attempted;
      const cost = access.pricing
        ? access.pricing(usage, effectiveModel)
        : charge(usage, channel, effectiveModel);
      const finalStatus = status === 'ok' ? (failed ? 'error' : ended ? 'ok' : 'incomplete') : status;
      const duration = Date.now() - start;
      const snapshot = cost.price_snapshot
        ? { ...cost.price_snapshot, model: effectiveModel, source: channel }
        : null;
      const v = { schema_version: 2, id, request_id: requestId, attempt_id: id, user_id: user?.profile,
        username: user?.name, source: channel, requested_model: requested, attempted_model: attempted, actual_model: actual ?? null,
        feature: access.feature || 'chat', input_tokens: cost.input, output_tokens: cost.output, cached_tokens: cost.cached,
        reasoning_tokens: cost.reasoning, total_tokens: cost.total, quantity: null,
        original_cost: cost.cny, currency: cost.cny === null ? null : 'CNY', cost_cny: cost.cny,
        cost_cny_pico: cost.cost_cny_pico ?? null, price_snapshot: snapshot,
        cost_type: cost.cny === null ? 'unknown' : 'estimated', status: finalStatus, duration_ms: duration,
        created_at: new Date(start).toISOString(),
        // Keep the previous shape and key namespace readable by existing clients.
        at: start, ms: duration, account: user?.name, channel, model: effectiveModel,
        input: cost.input, output: cost.output, total: cost.total, cached: cost.cached, cny: cost.cny };
      try {
        if (!user?.profile) throw new Error();
        await save('mb_meta', { k: `${prefix}${start}:${id}:${profileKey(user)}`, v }, { prefer: 'return=minimal', signal: AbortSignal.timeout(2500) });
      } catch { console.warn('chat audit write failed', id); }
    }
  };
}

export async function usagePage(req, res, params, auth = identity, read = select) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: '仅支持读取' });
  try {
    const user = await auth(req);
    if (!user?.profile) return res.status(401).json({ error: '请登录' });
    const all = params.get('scope') === 'all';
    if (all && !(user.name === 'qwwq' && user.admin === true)) return res.status(403).json({ error: '仅站长可查看全站' });
    const pattern = prefix + '*' + (all ? '' : ':' + profileKey(user));
    const before = params.get('before');
    if (before && !/^chatmeter:v1:\d{13}:[0-9a-f-]{36}:[0-9a-f]+$/.test(before)) return res.status(400).json({ error: '分页参数无效' });
    const want = Math.min(1000, Math.max(1, Number(params.get('limit')) || 50));
    const rows = await read('mb_meta', `k=like.${pattern}&select=k,v&order=k.desc&limit=${want + 1}` + (before ? `&k=lt.${before}` : ''));
    return res.status(200).json({ items: rows.slice(0, want).map(r => r.v), next: rows.length > want ? rows[want - 1].k : null });
  } catch { return res.status(503).json({ error: '用量记录暂不可用' }); }
}

const DAY = 86400000;
const beijingDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const picoNum = v => /^\d+$/.test(v?.cost_cny_pico ?? '') ? BigInt(v.cost_cny_pico) : (Number.isFinite(v?.cost_cny) ? BigInt(Math.round(v.cost_cny * 1e12)) : 0n);
const n = x => Number.isFinite(x) && x > 0 ? x : 0;

function bucket() {
  return { calls: 0, tokens: 0, pico: 0n, known: 0, unknown: 0, failed: 0, retries: 0, ms: 0 };
}
function bump(map, key, v) {
  let b = map.get(key);
  if (!b) { b = bucket(); map.set(key, b); }
  return add(b, v);
}
function add(b, v) {
  b.calls++;
  b.tokens += n(v.total_tokens ?? v.total);
  b.pico += picoNum(v);
  if (Number.isFinite(v.cost_cny) && v.cost_cny >= 0) b.known++; else b.unknown++;
  const st = String(v.status || '');
  if (st === 'error' || st.startsWith('http-') || st === 'network') b.failed++;
  if (st.startsWith('retry-')) b.retries++;
  b.ms += n(v.duration_ms ?? v.ms);
  return b;
}
function rank(map, key) {
  return [...map.entries()].map(([name, b]) => ({ name, calls: b.calls, tokens: b.tokens,
    cny: Number(b.pico) / 1e12, cost_cny_pico: String(b.pico), failed: b.failed }))
    .sort((a, c) => (c.pico > a.pico ? 1 : c.pico < a.pico ? -1 : c.calls - a.calls)).slice(0, key);
}

/**
 * 后端全量费用统计。分页拉尽审计记录后在服务端聚合，前端只消费汇总结果。
 * 支持 scope=mine|all、时间窗、以及按用户/模型/渠道/功能/状态筛选。
 */
export async function usageStats(req, res, params, auth = identity, read = select) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: '仅支持读取' });
  try {
    const user = await auth(req);
    if (!user?.profile) return res.status(401).json({ error: '请登录' });
    const all = params.get('scope') === 'all';
    if (all && !isAdmin(user)) return res.status(403).json({ error: '仅站长可查看全站' });
    const pattern = prefix + '*' + (all ? '' : ':' + profileKey(user));

    const model = (params.get('model') || '').slice(0, 200);
    const channel = (params.get('channel') || '').slice(0, 40);
    const feature = (params.get('feature') || '').slice(0, 40);
    const status = (params.get('status') || '').slice(0, 40);
    const days = Math.min(366, Math.max(1, Number(params.get('days')) || 30));
    const since = Date.now() - days * DAY;
    const until = Date.now();

    const total = bucket(), today = bucket(), month = bucket();
    const byModel = new Map(), byChannel = new Map(), byFeature = new Map(), byUser = new Map(), byDay = new Map();
    let scanned = 0, cursor = '';
    for (;;) {
      const page = await read('mb_meta', `k=like.${pattern}&select=k,v&order=k.desc&limit=500${cursor ? '&k=lt.' + cursor : ''}`);
      if (!page?.length) break;
      cursor = page[page.length - 1].k;
      for (const row of page) {
        const v = row.v || {};
        scanned++;
        if (model && v.actual_model !== model && v.attempted_model !== model && v.model !== model) continue;
        if (channel && v.source !== channel && v.channel !== channel) continue;
        if (feature && (v.feature || 'chat') !== feature) continue;
        if (status && String(v.status || '') !== status) continue;
        add(total, v);
        const at = Number(v.created_at ? Date.parse(v.created_at) : v.at) || 0;
        if (at >= since) {
          const dk = beijingDay(at);
          bump(byDay, dk, v);
          if (beijingDay(until) === dk) add(today, v);
          if (at >= until - 30 * DAY) add(month, v);
        }
        const mkey = v.actual_model || v.attempted_model || v.model || '未知';
        const ckey = v.source || v.channel || '未知';
        const fkey = v.feature || 'chat';
        bump(byModel, mkey, v);
        bump(byChannel, ckey, v);
        bump(byFeature, fkey, v);
        bump(byUser, v.username || '未知', v);
      }
      if (page.length < 500) break;
    }
    const wrap = b => ({ ...b, pico: String(b.pico), cny: Number(b.pico) / 1e12 });
    const trend = [...byDay.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1)
      .map(([day, b]) => ({ day, ...wrap(b) })).slice(-days);
    const unpriced = rank(byModel, 200).filter(x => x.calls && byModel.get(x.name).unknown > 0).map(x => x.name);
    return res.status(200).json({
      range: { days, since, until, scanned },
      today: wrap(today), month: wrap(month), total: wrap(total), trend,
      byModel: rank(byModel, 50), byChannel: rank(byChannel, 20), byFeature: rank(byFeature, 20),
      byUser: all ? rank(byUser, 50) : null, unpricedModels: unpriced,
      successRate: total.calls ? 1 - total.failed / total.calls : 1,
      avgMs: total.calls ? Math.round(total.ms / total.calls) : 0
    });
  } catch { return res.status(503).json({ error: '费用统计暂不可用' }); }
}
