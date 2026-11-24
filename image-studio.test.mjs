import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service';
process.env.AI_IMAGE_API_KEY = 'test-provider';
process.env.AI_IMAGE_BASE_URL = 'https://image.test/v1/';
process.env.AI_IMAGE_ALLOWED_USERS = '';
const { default: handler } = await import('./api/images.js');
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const token = c => `Bearer ${c.repeat(64)}`;
const testJson = data => Response.json(data);

async function request(method, authorization, body, url = '/api/images') {
  const result = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(data) { this.data = data; } };
  await handler({ method, headers: { authorization }, body, url }, result);
  return result;
}

test('authenticated generation, history, reference edits, owner isolation and daily quota', async t => {
  const rows = [];
  const objects = new Map();
  const upstream = [];
  let remoteResult = null;
  t.mock.method(globalThis, 'fetch', async (address, opts = {}) => {
    const u = new URL(address);
    const eq = k => u.searchParams.get(k)?.slice(3);
    const path = u.pathname;
    if (path.endsWith('/mb_sessions')) return testJson([{ name: eq('token').startsWith('a') ? 'alice' : 'bob' }]);
    if (path.endsWith('/mb_users')) return testJson([{ name: eq('name'), profile: `${eq('name')}-123`, admin: eq('name') === 'alice' }]);
    if (path.endsWith('/site_image_works')) {
      if (opts.method === 'POST') {
        const row = JSON.parse(opts.body);
        if (rows.some(x => x.owner === row.owner && x.slot === row.slot)) return new Response('', { status: 409 });
        rows.push({ ...row, created_at: '2026-11-24T00:00:00Z' });
        return new Response(null, { status: 204 });
      }
      const found = rows.filter(x => x.owner === eq('owner') && (!eq('id') || x.id === eq('id')) && (!u.searchParams.has('mime') || x.mime));
      if (opts.method === 'PATCH') found.forEach(x => Object.assign(x, JSON.parse(opts.body)));
      const cols = u.searchParams.get('select').split(',');
      return testJson(found.map(x => Object.fromEntries(cols.map(k => [k, x[k]]))));
    }
    if (path.startsWith('/storage/v1/object/')) {
      if (opts.method === 'POST') { objects.set(path, opts.body); return testJson({}); }
      return objects.has(path) ? new Response(objects.get(path)) : new Response('', { status: 404 });
    }
    if (u.host === 'image.test') {
      upstream.push(path);
      assert.equal(opts.headers.Authorization, 'Bearer test-provider');
      if (path.endsWith('/edits')) {
        assert.equal(opts.body.get('image').type, 'image/png');
        assert.equal(opts.body.get('model'), 'gpt-image-2.5-sunburst');
      } else assert.equal(JSON.parse(opts.body).model, 'gpt-image-2.5-flare');
      return testJson({ data: [remoteResult || { b64_json: png.toString('base64') }] });
    }
    assert.fail(`Unexpected request: ${u.origin}${path}`);
  });
  assert.equal((await request('GET')).statusCode, 401);
  assert.equal((await request('POST', token('b'), { prompt: 'test' })).statusCode, 403);
  assert.equal((await request('POST', token('a'), { prompt: 'test', reference: 'AAAA' })).statusCode, 400);
  const made = await request('POST', token('a'), { prompt: 'fox' });
  assert.equal(made.statusCode, 201);
  const { id } = JSON.parse(made.data).item;
  assert.equal((await request('GET', token('b'), undefined, `/api/images?id=${id}`)).statusCode, 404);
  assert.deepEqual((await request('GET', token('a'), undefined, `/api/images?id=${id}`)).data, png);
  assert.equal(JSON.parse((await request('GET', token('b'))).data).items.length, 0);
  assert.equal((await request('POST', token('a'), { prompt: 'more red', source_id: id })).statusCode, 201);
  assert.equal((await request('POST', token('a'), { prompt: 'reference', reference: png.toString('base64') })).statusCode, 201);
  assert.deepEqual(upstream, ['/v1/images/generations', '/v1/images/edits', '/v1/images/edits']);
  remoteResult = { url: 'https://other.test/never-fetch' };
  assert.equal((await request('POST', token('a'), { prompt: 'four' })).statusCode, 502);
  remoteResult = null;
  assert.equal((await request('POST', token('a'), { prompt: 'five' })).statusCode, 201);
  assert.equal((await request('POST', token('a'), { prompt: 'six' })).statusCode, 429);
  assert.equal(upstream.length, 5);
  assert.equal(JSON.parse((await request('GET', token('a'))).data).items.length, 4);
});
