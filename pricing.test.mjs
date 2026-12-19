import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePrice, chargeRule, normalizeRule, fxRate, ruleKey, parseRuleKey, catalog, meta } from './api/_lib/pricing.js';
import { usageStats, pricesPage, loadRules } from './api/_lib/usage.js';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const admin = { name: 'qwwq', profile: 'p-admin', admin: true };
const user = { name: 'reader', profile: 'p-1', admin: false };
const env = { AI_PRICES_CNY: '{"default:old":{"input":1,"output":2}}' };

test('内置价格库：覆盖主流厂商、缓存价与来源日期', () => {
  assert.ok(Object.keys(catalog).length > 500);
  assert.match(meta.source, /LiteLLM/);
  assert.match(meta.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
  for (const k of ['gpt-4o', 'claude-sonnet-4-5', 'gemini-2.5-flash', 'deepseek-chat', 'grok-4.5']) {
    assert.ok(catalog[k], k);
    assert.ok(catalog[k].input > 0 && catalog[k].output > 0, k);
  }
  // 别名解析：带厂商前缀的调用名也能命中裸名目录项
  assert.equal(resolvePrice('default', 'xai/grok-4.5', { overrides: {}, env: {} }).origin, 'catalog');
  assert.equal(catalog['gpt-4o'].currency, 'USD');
});

test('匹配优先级：站长 > 环境 > 内置，渠道默认兜底，停用跳过', () => {
  const overrides = {
    'default:gpt-4o': { input: 9, output: 9, currency: 'CNY' },
    'gpt-4o': { input: 8, output: 8, currency: 'CNY' },
    'default:*': { input: 7, output: 7, currency: 'CNY' }
  };
  assert.equal(resolvePrice('default', 'gpt-4o', { overrides, env }).origin, 'override');
  assert.equal(resolvePrice('default', 'gpt-4o', { overrides, env }).input, 9);
  assert.equal(resolvePrice('github', 'gpt-4o', { overrides, env }).input, 8); // 全局覆盖
  assert.equal(resolvePrice('default', 'old', { overrides, env }).input, 1); // env
  assert.equal(resolvePrice('default', 'other', { overrides, env }).input, 7); // 渠道默认
  assert.equal(resolvePrice('default', 'unknown', { overrides: {}, env: {} }), null); // 无规则
  overrides['gpt-4o'].disabled = true;
  assert.equal(resolvePrice('github', 'gpt-4o', { overrides, env }).origin, 'catalog'); // 全局覆盖停用后落到内置目录
  assert.equal(resolvePrice('github', 'not-in-catalog', { overrides, env }), null); // default:* 不适用于 github 渠道
});

test('USD 按汇率换算、缓存不重复计、未知价不记零', () => {
  const rule = resolvePrice('default', 'gpt-4o', { overrides: {}, env: {} });
  const cost = chargeRule({ prompt_tokens: 1000000, completion_tokens: 100000, prompt_tokens_details: { cached_tokens: 400000 } }, rule, 7.2);
  // (600k*2.5 + 400k*1.25 + 100k*10)/1e6 = 3.0 USD *7.2 = 21.6
  assert.equal(cost.cny, 21.6);
  assert.equal(cost.cost_cny_pico, '21600000000000');
  assert.equal(cost.price_snapshot.fx, 7.2);
  const none = chargeRule({ prompt_tokens: 10 }, null, 7.2);
  assert.equal(none.cny, null);
  assert.equal(none.cost_cny_pico, null);
  assert.equal(chargeRule({ prompt_tokens: 5, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 9 } }, rule, 7.2).cny, null);
});

test('规则键编解码与标准化', () => {
  assert.deepEqual(parseRuleKey(ruleKey('default', 'gpt-4o')), { channel: 'default', model: 'gpt-4o' });
  assert.equal(parseRuleKey('bad'), null);
  assert.equal(normalizeRule({ input: -1, output: 2 }), null);
  assert.equal(normalizeRule({ input: 1, output: 2, currency: 'JPY' }).currency, 'CNY');
  assert.equal(fxRate({ AI_USD_CNY: '8' }), 8);
  assert.equal(fxRate({ AI_USD_CNY: 'bad' }), 7.2);
});

test('价格接口：仅站长可读写，校验规则并支持删除', async () => {
  const res = () => ({ setHeader() {}, status(c) { this.code = c; return this; }, json(v) { this.data = v; return this; } });
  const store = new Map();
  const read = async () => [...store].map(([k, v]) => ({ k, v }));
  const write = async (_, row) => { store.set(row.k, row.v); };
  const del = async (_, q) => { store.delete(q.replace('k=eq.', '')); };
  const post = (body) => ({ method: 'POST', body });
  await pricesPage({ method: 'GET' }, res(), null, async () => user, read, write, del).then(r => assert.equal(r.code, 403));
  await pricesPage({ method: 'GET' }, res(), null, async () => null, read, write, del).then(r => assert.equal(r.code, 401));
  const ok = res();
  await pricesPage({ method: 'GET' }, res(), null, async () => admin, read, write, del).then(r => { assert.equal(r.code, 200); assert.ok(r.data.builtin['gpt-4o']); });
  await pricesPage(post({ channel: 'default', model: 'x', rule: { input: 1, output: 2 } }), res(), null, async () => admin, read, write, del).then(r => assert.equal(r.code, 200));
  assert.ok((await loadRules(read))['default:x']);
  await pricesPage(post({ channel: 'default', model: 'x', rule: { input: -1, output: 2 } }), res(), null, async () => admin, read, write, del).then(r => assert.equal(r.code, 400));
  await pricesPage(post({ op: 'delete', channel: 'default', model: 'x' }), res(), null, async () => admin, read, write, del).then(r => assert.equal(r.code, 200));
  assert.equal((await loadRules(read))['default:x'], undefined);
});

test('费用统计：后端全量分页、按模型/渠道聚合、权限隔离', async () => {
  const now = Date.now();
  const hk = (p) => Buffer.from(p).toString('hex');
  const rows = [
    { k: 'chatmeter:v1:1:a:' + hk(user.profile), v: { username: 'reader', source: 'default', actual_model: 'gpt-4o', feature: 'chat',
      status: 'ok', created_at: new Date(now).toISOString(), total_tokens: 100, cost_cny_pico: '1000000000', duration_ms: 500 } },
    { k: 'chatmeter:v1:2:b:' + hk(user.profile), v: { username: 'reader', source: 'github', attempted_model: 'gpt-4o-mini', feature: 'vibe',
      status: 'error', created_at: new Date(now).toISOString(), total_tokens: 50, cost_cny: null, duration_ms: 800 } },
    { k: 'chatmeter:v1:3:c:' + hk('other-profile'), v: { username: 'other', source: 'default', model: 'deepseek-chat', feature: 'chat',
      status: 'ok', at: now, total_tokens: 30, cost_cny: 0.00002, duration_ms: 200 } }
  ];
  const mineKey = Buffer.from(user.profile).toString('hex');
  const adminKey = Buffer.from(admin.profile).toString('hex');
  const read = async (_, q) => rows.filter(r =>
    q.includes(mineKey) ? r.k.endsWith(':' + mineKey) :
    q.includes(adminKey) ? r.k.endsWith(':' + adminKey) : true);
  const res = () => ({ setHeader() {}, status(c) { this.code = c; return this; }, json(v) { this.data = v; return this; } });
  const mine = res();
  await usageStats({ method: 'GET' }, mine, new URLSearchParams({ scope: 'mine' }), async () => user, read);
  assert.equal(mine.code, 200);
  assert.equal(mine.data.range.scanned, 2);
  assert.equal(mine.data.total.calls, 2);
  assert.equal(mine.data.total.tokens, 150);
  assert.equal(mine.data.byModel[0].name, 'gpt-4o');
  assert.ok(mine.data.trend.length >= 1);
  assert.ok(mine.data.unpricedModels.includes('gpt-4o-mini'));
  assert.equal(mine.data.byUser, null);
  const all = res();
  await usageStats({ method: 'GET' }, all, new URLSearchParams({ scope: 'all' }), async () => admin, read);
  assert.equal(all.data.range.scanned, 3);
  assert.equal(all.data.byUser.length, 2);
  await usageStats({ method: 'GET' }, res(), new URLSearchParams({ scope: 'all' }), async () => user, read).then(r => assert.equal(r.code, 403));
  const filtered = res();
  await usageStats({ method: 'GET' }, filtered, new URLSearchParams({ scope: 'mine', feature: 'vibe' }), async () => user, read);
  assert.equal(filtered.data.total.calls, 1);
});

test('前端：页面脚本可解析，CSV 单元格防公式注入', async () => {
  const js = await readFile(new URL('assets/usage.js', import.meta.url), 'utf8');
  new Script(js); // 语法检查
  const sandbox = {
    URLSearchParams, Blob: function () {}, setTimeout, console,
    document: { querySelector() { return null; } },
    localStorage: { getItem() { return null; } },
    fetch() { return { then() { return this; }, catch() { return this; } }; }
  };
  sandbox.window = sandbox;
  new Script(js + '\nwindow.__csv=window.UsageCenter.csvCell;').runInNewContext(sandbox);
  assert.equal(sandbox.__csv('=1+1'), '"\'=1+1"');
  assert.equal(sandbox.__csv('正常'), '"正常"');
  assert.equal(sandbox.__csv('-5'), '"\'-5"');
  assert.equal(sandbox.__csv('  x'), '"\'  x"');
  const html = await readFile(new URL('usage.html', import.meta.url), 'utf8');
  assert.match(html, /assets\/usage\.js/);
  assert.match(html, /id="uc-cards"/);
});
