/* ============================================================
   游戏云存档 API 测试（本地跑：node gamecloud.test.mjs）
   不连真实数据库：用内存版 PostgREST 桩替换全局 fetch，
   覆盖 登录 / 存档 / 读档 / 未登录 / 密码错误 五条链路。
   ============================================================ */

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';

/* ---------------- 内存版数据库 ---------------- */

const db = {
  users: new Map(),   // name → row
  sessions: new Map(),// token → {token, name}
  saves: new Map()    // "name|gid|type" → {id, save}
};

function matches(row, search) {
  for (const [key, value] of search) {
    if (!value.startsWith('eq.')) continue;
    if (String(row[key]) !== value.slice(3)) return false;
  }
  return true;
}

globalThis.fetch = async (address, opts = {}) => {
  const u = new URL(address);
  const table = u.pathname.split('/').pop();
  const search = [...u.searchParams].filter(([k]) => !['select', 'order', 'limit'].includes(k));
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });

  if (table === 'mb_users') {
    return reply([...db.users.values()].filter(r => matches(r, search)));
  }
  if (table === 'mb_sessions') {
    if (opts.method === 'POST') {
      const row = JSON.parse(opts.body);
      db.sessions.set(row.token, row);
      return new Response(null, { status: 201 });
    }
    if (opts.method === 'DELETE') {
      const token = search.find(([k]) => k === 'token')?.[1].slice(3);
      db.sessions.delete(token);
      return new Response(null, { status: 204 });
    }
    return reply([...db.sessions.values()].filter(r => matches(r, search)));
  }
  if (table === 'mb_game_saves') {
    if (opts.method === 'POST') {
      const row = JSON.parse(opts.body);
      db.saves.set(`${row.name}|${row.gid}|${row.type}`, { id: db.saves.size + 1, name: row.name, gid: row.gid, type: row.type, save: row.save });
      return new Response(null, { status: 201 });
    }
    if (opts.method === 'DELETE') {
      const id = Number(search.find(([k]) => k === 'id')?.[1].slice(3));
      for (const [key, row] of db.saves) if (row.id === id) db.saves.delete(key);
      return new Response(null, { status: 204 });
    }
    const rows = [...db.saves.values()].filter(r => matches(r, search));
    return reply(rows);
  }
  return reply([]);
};

/* ---------------- 请求/响应桩 ---------------- */

function makeReq(method, url, headers = {}, formBody = '') {
  return {
    method,
    url,
    headers,
    body: Buffer.from(formBody, 'utf8')
  };
}

function makeRes() {
  const res = {
    statusCode: 0, headers: {}, bodyText: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(t) { this.bodyText = t || ''; }
  };
  return res;
}

async function call(action, { cookie = '', form = '' } = {}) {
  const { default: handler } = await import('./api/ops.js?call=' + Math.random());
  const p = action ? `gamecloud/${action}` : 'gamecloud';
  const url = `http://local/api/ops?__p=${p}`;
  const headers = {};
  if (cookie) headers.cookie = cookie;
  const res = makeRes();
  await handler(makeReq('POST', url, headers, form), res);
  return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.bodyText || '{}') };
}

const encodeForm = fields => Object.entries(fields).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/* ---------------- 准备账号 ---------------- */

const { hashPassword } = await import('./memory-box/lib/auth.js?seed=' + Math.random());
db.users.set('tester', { name: 'tester', disabled: false, salt: 'abcd1234', hash: hashPassword('secret123', 'abcd1234') });

/* ---------------- 用例 ---------------- */

test('未登录存档被拒绝', async () => {
  const r = await call('save', { form: encodeForm({ type: '1', save: 'QUFB', gid: 'cav2' }) });
  assert.equal(r.body.code, 0);
  assert.match(r.body.data, /未登录/);
});

test('密码错误登录失败', async () => {
  const r = await call('login', { form: encodeForm({ username: 'tester', pwd: 'wrong' }) });
  assert.equal(r.body.code, 0);
});

test('登录成功并种 cookie，返回游戏兼容格式', async () => {
  const r = await call('login', { form: encodeForm({ username: 'tester', pwd: 'secret123' }) });
  assert.equal(r.body.code, 1);
  const setCookie = r.headers['set-cookie'];
  assert.match(setCookie, /cav2_token=[0-9a-f]{64}/);
  assert.match(setCookie, /HttpOnly/);
});

test('登录后存档成功，读档返回原串', async () => {
  const login = await call('login', { form: encodeForm({ username: 'tester', pwd: 'secret123' }) });
  const cookie = login.headers['set-cookie'].split(';')[0];

  const save = await call('save', { cookie, form: encodeForm({ type: '1', save: 'U0FWRURfREFUQQ', gid: 'cav2' }) });
  assert.equal(save.body.code, 1);
  assert.equal(save.body.data, '保存成功');

  const get = await call('get', { cookie, form: encodeForm({ type: '1', gid: 'cav2' }) });
  assert.equal(get.body.code, 1);
  assert.equal(get.body.data, 'U0FWRURfREFUQQ');
});

test('没有的存档槽返回 code 0 + 空串（游戏按新游戏处理）', async () => {
  const login = await call('login', { form: encodeForm({ username: 'tester', pwd: 'secret123' }) });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const get = await call('get', { cookie, form: encodeForm({ type: 'clearance', gid: 'cav2' }) });
  assert.deepEqual(get.body, { code: 0, data: '' });
});

test('重复存档覆盖旧档，不产生两行', async () => {
  const login = await call('login', { form: encodeForm({ username: 'tester', pwd: 'secret123' }) });
  const cookie = login.headers['set-cookie'].split(';')[0];
  await call('save', { cookie, form: encodeForm({ type: '1', save: 'NEW1', gid: 'cav2' }) });
  await call('save', { cookie, form: encodeForm({ type: '1', save: 'NEW2', gid: 'cav2' }) });
  const get = await call('get', { cookie, form: encodeForm({ type: '1', gid: 'cav2' }) });
  assert.equal(get.body.data, 'NEW2');
  assert.equal([...db.saves.keys()].filter(k => k === 'tester|cav2|1').length, 1);
});

test('注销后 cookie 失效，存档再次被拒', async () => {
  const login = await call('login', { form: encodeForm({ username: 'tester', pwd: 'secret123' }) });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const out = await call('logout', { cookie, form: '' });
  assert.equal(out.body.code, 1);
  const save = await call('save', { cookie, form: encodeForm({ type: '1', save: 'XX', gid: 'cav2' }) });
  assert.equal(save.body.code, 0);
});

test('根路径返回服务信息', async () => {
  const r = await call('', {});
  assert.equal(r.body.ok, true);
  assert.equal(r.body.service, 'gamecloud');
});
