// 价格规则解析与计价核心。数据来自随代码发布的内置目录，
// 站长可通过 mb_meta 覆盖/停用；历史费用只认写入时的价格快照。
import { catalog, meta } from './pricing-catalog.mjs';

export { catalog, meta };

const RULE_PREFIX = 'price:v1:';
const FX_DEFAULT = 7.2; // 仅在站长/环境变量未配置 USD→CNY 汇率时的基线，可覆盖

const num = n => Number.isFinite(n) && n >= 0 ? n : null;
const scaled = n => {
  if (!Number.isFinite(n) || n < 0) return null;
  const v = Math.round(n * 1e8);
  return Number.isSafeInteger(v) && v / 1e8 === n ? BigInt(v) : null;
};

export function fxRate(env = process.env) {
  const n = Number(env.AI_USD_CNY);
  return Number.isFinite(n) && n > 0 && n < 100 ? n : FX_DEFAULT;
}

/** 把任意来源的规则标准化；返回 null 表示无效。 */
export function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = num(raw.input), output = num(raw.output);
  if (input === null || output === null) return null;
  const cached = num(raw.cached);
  const currency = raw.currency === 'USD' ? 'USD' : 'CNY';
  const rule = { input, output, currency, unit: 'per_1M_tokens' };
  if (cached !== null) rule.cached = cached;
  if (raw.reasoning !== undefined && num(raw.reasoning) !== null) rule.reasoning = raw.reasoning;
  if (raw.vendor) rule.vendor = String(raw.vendor).slice(0, 60);
  if (raw.note) rule.note = String(raw.note).slice(0, 200);
  if (raw.disabled === true) rule.disabled = true;
  return rule;
}

/** 旧环境变量 AI_PRICES_CNY 是 {"channel:model":{input,output,cached}}，单位为 CNY/1M。 */
function envRules(env) {
  let map = {};
  try { map = JSON.parse(env.AI_PRICES_CNY || '{}') || {}; } catch { return {}; }
  const out = {};
  if (typeof map !== 'object' || Array.isArray(map)) return out;
  for (const [key, value] of Object.entries(map)) {
    const rule = normalizeRule(value);
    if (rule) out[key] = { ...rule, currency: 'CNY' };
  }
  return out;
}

/**
 * 解析某次调用的实际价格。
 * 优先级：站长精确 → 站长全局 → env 精确 → env 全局 → 内置目录精确 → 内置目录全局 → 渠道默认 → 未知。
 * overrides 形如 { 'channel:model': rule, 'model': rule, 'channel:*': rule }。
 */
export function resolvePrice(channel, model, { overrides = {}, env = process.env } = {}) {
  const envMap = envRules(env);
  // 同一模型可能以裸名或「厂商/模型」两种形式出现，两者都要能命中目录。
  const aliases = [model];
  const bare = String(model || '').replace(/^[a-z0-9_-]+\//i, '');
  if (bare && bare !== model) aliases.push(bare);
  const chain = [];
  for (const name of aliases) {
    chain.push(
      [`${channel}:${name}`, overrides, 'override'],
      [name, overrides, 'override'],
      [`${channel}:${name}`, envMap, 'env'],
      [name, envMap, 'env'],
      [`${channel}:${name}`, catalog, 'catalog'],
      [name, catalog, 'catalog']
    );
  }
  chain.push(
    [`${channel}:*`, overrides, 'override'],
    [`${channel}:*`, envMap, 'env'],
    [`${channel}:*`, catalog, 'catalog']
  );
  for (const [key, source, origin] of chain) {
    const raw = source[key];
    if (!raw) continue;
    const rule = normalizeRule(raw);
    if (!rule || rule.disabled) continue;
    if (!rule.vendor && origin === 'catalog' && catalog[key]?.vendor) rule.vendor = catalog[key].vendor;
    return { key, origin, ...rule };
  }
  return null;
}

/**
 * 基于已解析规则计价。返回统一的 token 统计 + 精确整数费用（pico CNY = 1e-12 元）。
 * 价格单位恒为 per 1M tokens；USD 按 fx 换算成 CNY。
 */
export function chargeRule(usage, rule, fx = fxRate()) {
  const input = num(usage?.prompt_tokens ?? usage?.input_tokens);
  const output = num(usage?.completion_tokens ?? usage?.output_tokens);
  const cached = num(usage?.prompt_tokens_details?.cached_tokens ?? usage?.input_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens);
  const reasoning = num(usage?.completion_tokens_details?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens);
  const total = num(usage?.total_tokens) ?? (input !== null && output !== null && Number.isSafeInteger(input + output) ? input + output : null);
  const result = { input, output, total, cached, reasoning, cny: null, cost_cny_pico: null, price_snapshot: null };
  if (!rule || input === null || output === null || cached > input || reasoning > output) return result;

  const i = scaled(rule.input), o = scaled(rule.output);
  const c = (rule.cached === undefined || rule.cached === null) ? i : scaled(rule.cached);
  if (i === null || o === null || c === null) return result;

  const hit = BigInt(cached ?? 0);
  const sum = (BigInt(input) - hit) * i + hit * c + BigInt(output) * o;
  const fxFixed = rule.currency === 'USD' ? BigInt(Math.round(fx * 1e8)) : 100000000n;
  const denom = 10000000000n; // 1e10
  const pico = (sum * fxFixed + denom / 2n) / denom;

  const snapshot = { ...rule, fx: rule.currency === 'USD' ? fx : null, at: new Date().toISOString() };
  return {
    ...result,
    cny: Number(pico) / 1e12,
    cost_cny_pico: String(pico),
    price_snapshot: snapshot
  };
}

/** 组装审计记录时调用：解析 + 计价一步到位。 */
export function priceFor(usage, channel, model, ctx = {}) {
  const rule = resolvePrice(channel, model, ctx);
  return chargeRule(usage, rule, ctx.fx ?? fxRate(ctx.env));
}

/** mb_meta 键工具：把 (channel, model) 编码成可检索的键。 */
export function ruleKey(channel, model) {
  return `${RULE_PREFIX}${channel}:${model}`;
}
export function parseRuleKey(k) {
  if (typeof k !== 'string' || !k.startsWith(RULE_PREFIX)) return null;
  const rest = k.slice(RULE_PREFIX.length);
  const idx = rest.indexOf(':');
  if (idx < 1) return null;
  return { channel: rest.slice(0, idx), model: rest.slice(idx + 1) };
}
export const rulePattern = `${RULE_PREFIX}*`;
