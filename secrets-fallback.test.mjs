import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://db.test';

const store = new Map();
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async (address, opts = {}) => {
  const u = new URL(address);
  const path = u.pathname;
  if (path.endsWith('/mb_secrets')) {
    if (opts.method === 'POST') {
      const row = JSON.parse(opts.body);
      store.set(row.name, row);
      return new Response(null, { status: 204 });
    }
    if (opts.method === 'DELETE') {
      store.delete(u.searchParams.get('name')?.slice(3));
      return new Response(null, { status: 204 });
    }
    const name = u.searchParams.get('name')?.slice(3);
    const row = store.get(name);
    return json(row ? [{ provider: row.provider, secret: row.secret, updated_at: null }] : []);
  }
  return json([]);
};

let seq = 0;
async function fresh() {
  seq += 1;
  return import('./memory-box/lib/secrets.js?case=' + seq);
}

test('没有 MB_SECRET_KEY 时自动从服务端密钥派生，仍能加密存取', async () => {
  delete process.env.MB_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-fallback';
  const s = await fresh();

  assert.equal(s.canStoreSecrets(), true);
  assert.equal(s.usingBuiltinMaterial(), true);

  const saved = await s.setSecret('image_api_key', 'sk-fallback-123', 'https://aiapi.market/v1');
  assert.deepEqual(saved, {});
  assert.match(store.get('image_api_key').secret, /^v2\./);
  assert.ok(!store.get('image_api_key').secret.includes('sk-fallback-123'));

  const got = await s.getSecret('image_api_key');
  assert.equal(got.secret, 'sk-fallback-123');
  assert.equal(got.provider, 'https://aiapi.market/v1');
});

test('以后补上 MB_SECRET_KEY，旧密文照样能解出来', async () => {
  delete process.env.MB_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-fallback';
  const before = await fresh();
  await before.setSecret('legacy_key', 'sk-legacy');

  process.env.MB_SECRET_KEY = 'later-added-master-key-0123456789abcdef';
  const after = await fresh();

  assert.equal(after.usingBuiltinMaterial(), false);
  assert.equal((await after.getSecret('legacy_key')).secret, 'sk-legacy');

  await after.setSecret('new_key', 'sk-new');
  assert.match(store.get('new_key').secret, /^v1\./);
  assert.equal((await after.getSecret('new_key')).secret, 'sk-new');
});

test('两份材料都缺时明确拒绝，而不是存明文', async () => {
  delete process.env.MB_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const s = await fresh();

  assert.equal(s.canStoreSecrets(), false);
  const result = await s.setSecret('nope', 'sk-should-fail');
  assert.ok(result.error);
  assert.equal(store.has('nope'), false);
});
