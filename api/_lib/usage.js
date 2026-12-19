import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { insert, select } from '../../memory-box/lib/supa.js';
import { identity } from '../../memory-box/lib/auth.js';

const prefix = 'chatmeter:v1:';
const profileKey = user => Buffer.from(user.profile).toString('hex');
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
// Prices are CNY per million tokens, with at most eight decimal places.
function scaledRate(n) {
  if (!Number.isFinite(n) || n < 0) return null;
  const scaled = Math.round(n * 1e8);
  return Number.isSafeInteger(scaled) && scaled / 1e8 === n ? BigInt(scaled) : null;
}

export function charge(usage, channel, model, config = process.env.AI_PRICES_CNY) {
  const input = count(usage?.prompt_tokens ?? usage?.input_tokens);
  const output = count(usage?.completion_tokens ?? usage?.output_tokens);
  const cached = count(usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens);
  const reasoning = count(usage?.completion_tokens_details?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens);
  const total = count(usage?.total_tokens) ?? (input !== null && output !== null ? count(input + output) : null);
  const result = { input, output, total, cached, reasoning, cny: null, cost_cny_pico: null };
  let rate;
  try { rate = JSON.parse(config)?.[channel + ':' + model]; } catch { return result; }
  const i = scaledRate(rate?.input), o = scaledRate(rate?.output);
  const c = rate?.cached === undefined ? i : scaledRate(rate.cached);
  if (input === null || output === null || i === null || o === null || c === null || cached > input || reasoning > output) return result;
  if (c !== i && cached === null) return result;
  const hit = BigInt(cached ?? 0);
  const pico = ((BigInt(input) - hit) * i + hit * c + BigInt(output) * o + 50n) / 100n;
  return { ...result, cny: Number(pico) / 1e12, cost_cny_pico: String(pico), rates: { input: rate.input, output: rate.output, cached: rate.cached } };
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
      const cost = charge(usage, channel, actual ?? attempted);
      const finalStatus = status === 'ok' ? (failed ? 'error' : ended ? 'ok' : 'incomplete') : status;
      const duration = Date.now() - start;
      const v = { schema_version: 2, id, request_id: requestId, attempt_id: id, user_id: user?.profile,
        username: user?.name, source: channel, requested_model: requested, attempted_model: attempted, actual_model: actual ?? null,
        feature: 'chat', input_tokens: cost.input, output_tokens: cost.output, cached_tokens: cost.cached,
        reasoning_tokens: cost.reasoning, total_tokens: cost.total, quantity: null,
        original_cost: cost.cny, currency: cost.cny === null ? null : 'CNY', cost_cny: cost.cny,
        price_snapshot: cost.rates ? { ...cost.rates, model: actual ?? attempted, source: channel, unit: 'per_million_tokens' } : null,
        cost_type: cost.cny === null ? 'unknown' : 'estimated', status: finalStatus, duration_ms: duration,
        created_at: new Date(start).toISOString(),
        // Keep the previous shape and key namespace readable by existing clients.
        at: start, ms: duration, account: user?.name, channel, model: actual ?? attempted, ...cost };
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
    const rows = await read('mb_meta', `k=like.${pattern}&select=k,v&order=k.desc&limit=51` + (before ? `&k=lt.${before}` : ''));
    return res.status(200).json({ items: rows.slice(0,50).map(r => r.v), next: rows.length > 50 ? rows[49].k : null });
  } catch { return res.status(503).json({ error: '用量记录暂不可用' }); }
}
