import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('图片保存用字符串账号，签名与确认沿用同一会话', async () => {
  const script = await readFile(new URL('./assets/image-studio.js', import.meta.url), 'utf8');
  const save = script.slice(script.indexOf('  function safeName('), script.indexOf('  /* ---------------- 密钥'));
  const calls = [];
  let listener;
  let sessionToken = 'original';
  let changed = false;
  const blob = new Blob(['test'], { type: 'image/png' });
  const context = vm.createContext({
    $: () => ({ addEventListener: (_, fn) => { listener = fn; } }),
    current: { id: 'test', blob, prompt: '测试' }, saved: new Set(), saving: false,
    status() {}, updateControls() {}, EXT: { 'image/png': 'png' }, token: 'original',
    verifySession() { if (sessionToken !== 'original') throw new Error('会话已切换'); },
    window: { MB: { session: async () => { if (changed) sessionToken = 'other'; return { user: 'test-user' }; },
      api: async (path, options) => { calls.push([path, options]); return { upload: '/ticket', ticket: 'test' }; } } },
    fetch: async (path, options) => { calls.push([path, options]); return { ok: true }; }
  });
  vm.runInContext(save, context);
  await listener();
  assert.deepEqual(calls.map(([path]) => path), ['/upload/sign', '/ticket', '/upload/commit']);
  assert.match(calls[0][1].json.path, /^\/users\/test-user\/图片工作室\//);
  assert.equal(calls[2][1].json.path, calls[0][1].json.path);
  assert.equal(calls[2][1].headers.Authorization, 'Bearer original');
  assert.equal(calls[1][1].body, blob);
  context.saved.clear();
  calls.length = 0;
  changed = true;
  await listener();
  assert.equal(calls.length, 0);
});

test('澪手账：贴纸不占独立公式的位置，长公式按整行缩放', async () => {
  const { stickerPlan, noteRuns, composeRows } = await import('./assets/character-notes.js');
  const reply = '斜率变化\n\n$$\\frac{a}{b}$$\n\n重点：链式法则';
  const plan = stickerPlan('观察曲线', reply, 'margin');
  assert.ok(plan.some(block => block.side === 'left'));
  assert.ok(plan.some(block => block.side === 'right'));
  assert.equal(plan.find(block => block.section.startsWith('$$')).side, '');
  const runs = noteRuns('分式 $a/b$\n\\[c=d\\]');
  assert.deepEqual(runs.filter(run => run.tex).map(run => [run.tex, run.display]), [['a/b', false], ['c=d', true]]);
  const [row] = composeRows([{ image: {}, display: true, w: 200, h: 60, depth: 20 }], 100, s => s.length);
  assert.equal(row.width, 100);
  assert.equal(row.display, true);
});

test('澪手账：纯贴图不请求生图；插画先于文字且失败不归档', async () => {
  const script = await readFile(new URL('./assets/character-notes.js', import.meta.url), 'utf8');
  const run = async (mode, failArt = false) => {
    const calls = [], form = {}, nodes = new Map();
    let replyMessages;
    const get = id => {
      if (!nodes.has(id)) nodes.set(id, { value: '', dataset: {}, replaceChildren() {} });
      return nodes.get(id);
    };
    get('form').onsubmit = null;
    get('source').value = '先停下来思考';
    get('file').files = [];
    const start = script.indexOf('  $("form").onsubmit =');
    const end = script.indexOf('\n  (async () => {', start);
    const { stickerPlan, isIllustrated, illustrationPrompt, mioReplyPrompt } = await import('./assets/character-notes.js');
    const context = vm.createContext({
      $: id => id === 'form' ? form : get(id), busy: false, saving: false, folder: '/users/test/角色笔记',
      current: null, previewUrl: '', structuredClone, prefs: { mode, reply: true, style: 'sea', layout: 'margin', prompts: { sea: '' } },
      saveCurrentControls() {}, textChoices: new Map(), say: (_, value) => calls.push(value), guard() {},
      readAnswer: async () => '澪的琥珀色眼睛在那一笔上停了停。她把便签往旁边推了半寸。\n\n重点：留白', illustrationPrompt, stickerPlan, isIllustrated, mioReplyPrompt,
      showNoteAnswer: async (target, value) => { target.textContent = value; },
      COVER: 'assets/mio-cover.jpg', ASSETS: 'assets/mio-scrapbook/', Blob, URL, Image: class {},
      crypto: { randomUUID: () => '12345678-1234-1234-1234-123456789012' },
      bitmap: async () => ({ close() {} }), fileData: async () => 'data:image/jpeg;base64,Zm9v',
      fetch: async path => ({ ok: !path.endsWith('paper.webp'), blob: async () => new Blob([path]) }),
      site: async (path, options) => {
        calls.push(`${options?.method || 'GET'} ${path}`);
        if (options?.method === 'POST' && path === '/api/images') {
          const body = JSON.parse(options.body);
          assert.equal(body.size, '1024x1536');
          assert.match(body.prompt, /页顶、页腰、页尾/);
          if (failArt) throw new Error('测试：底图失败');
        }
        if (path === '/api/chat') replyMessages = JSON.parse(options.body).messages;
        return { json: async () => ({ canGenerate: true, free: false }), blob: async () => new Blob(['illustration']) };
      },
      renderNote: async ({ art, paper, stickers, reply }) => {
        assert.equal(Boolean(art), mode === 'illustrated');
        assert.ok(paper && stickers.get('ponder') && stickers.get('memo'));
        assert.match(reply, /^澪的琥珀色眼睛[^\n]+\n\n重点/);
        calls.push('render'); return new Blob(['jpg'], { type: 'image/jpeg' });
      },
      archive: async item => { assert.match(item.path, /^\/users\/test\/角色笔记\//); calls.push('archive'); }
    });
    vm.runInContext(script.slice(start, end), context);
    await form.onsubmit({ preventDefault() {} });
    if (context.previewUrl) URL.revokeObjectURL(context.previewUrl);
    if (!failArt) {
      assert.equal(replyMessages[0].role, 'system');
      assert.match(replyMessages[0].content, /第三人称小场景[\s\S]+约240至360字[\s\S]+连贯的动作链[\s\S]+俏皮灵动[\s\S]+身体性和重量感[\s\S]+重心[\s\S]+脚尖勾住椅子横档[\s\S]+不写性暗示[\s\S]+空一行/);
      assert.doesNotMatch(replyMessages[0].content, /60至110字|两到三句/);
      assert.equal(replyMessages[1].content, '先停下来思考');
      assert.match(get('answer').textContent, /^澪的琥珀色眼睛/);
    }
    return calls.filter(x => /^(GET |POST |render$|archive$|没有生成)/.test(x));
  };
  assert.deepEqual(await run('stickers'), ['POST /api/chat', 'render', 'archive']);
  assert.deepEqual(await run('illustrated'), ['GET /api/images', 'POST /api/images', 'POST /api/chat', 'render', 'archive']);
  assert.deepEqual(await run('illustrated', true), ['GET /api/images', 'POST /api/images', '没有生成新笔记：测试：底图失败']);
});

process.env.SUPABASE_URL = 'https://db.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service';
process.env.MB_SECRET_KEY = 'unit-test-secret-key';
delete process.env.AI_IMAGE_API_KEY;
delete process.env.AI_IMAGE_BASE_URL;

const { default: handler } = await import('./api/images.js');

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const token = c => `Bearer ${c.repeat(64)}`;

async function call(method, authorization, body, url = '/api/images') {
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(data) { this.data = data; }
  };
  await handler({ method, headers: { authorization }, body, url }, res);
  return res;
}

function json(data) { return Response.json(data); }

test('免密钥通道可用、密钥永不回传、只有管理员能改密钥', async t => {
  const secrets = new Map();
  const prefs = new Map();
  const upstream = [];

  t.mock.method(globalThis, 'fetch', async (address, opts = {}) => {
    const u = new URL(address);
    const eq = k => u.searchParams.get(k)?.slice(3);
    const path = u.pathname;

    if (path.endsWith('/mb_sessions')) {
      const who = { a: 'alice', b: 'bob', c: 'carol' }[eq('token')[0]] || 'bob';
      return json([{ name: who, token: eq('token') }]);
    }
    if (path.endsWith('/mb_users')) {
      const name = eq('name');
      return json([{ name, profile: `${name}-prof`, admin: name === 'alice', disabled: false }]);
    }
    if (path.endsWith('/mb_secrets')) {
      if (opts.method === 'POST') {
        const row = JSON.parse(opts.body);
        secrets.set(row.name, row);
        return new Response(null, { status: 204 });
      }
      if (opts.method === 'DELETE') { secrets.clear(); return new Response(null, { status: 204 }); }
      const row = secrets.get(eq('name'));
      return json(row ? [{ provider: row.provider, secret: row.secret, updated_at: null }] : []);
    }
    if (path.endsWith('/mb_meta')) {
      const body=opts.body && JSON.parse(opts.body), key=body?.k || eq('k');
      if(opts.method==='POST'){prefs.set(key,body.v);return json([])}
      if(opts.method==='PATCH'){
        if(Number(eq('v'))!==prefs.get(key))return json([]);
        prefs.set(key,body.v);return json([{k:key}]);
      }
      return json(prefs.has(key)?[{v:prefs.get(key)}]:[]);
    }
    if (path.endsWith('/mb_prefs')) {
      if (opts.method === 'POST') {
        const row = JSON.parse(opts.body);
        prefs.set(row.name + '|' + row.k, row.v);
        return new Response(null, { status: 204 });
      }
      const key = eq('name') + '|' + eq('k');
      return json(prefs.has(key) ? [{ v: prefs.get(key) }] : []);
    }
    if (u.host === 'image.pollinations.ai') {
      upstream.push(path);
      if (path === '/models') return json(['flux', 'turbo']);
      return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    if (u.host === 'image.test') {
      upstream.push(path);
      assert.equal(opts.headers.Authorization, 'Bearer sk-live');
      if (path.endsWith('/models')) return json({ data: [{ id: 'img-a' }, { id: 'img-b' }] });
      const prompt = typeof opts.body === 'string' && JSON.parse(opts.body).prompt;
      if (prompt === 'busy') return new Response(null,{status:429});
      if (prompt === 'invalid') return new Response('<html>error</html>');
      if (prompt === 'binary') return new Response(png);
      if (prompt === 'inline') return json({images:['data:image/png;base64,'+png.toString('base64')]});
      return json({ data: [{ b64_json: png.toString('base64') }] });
    }
    assert.fail(`unexpected ${u.origin}${path}`);
  });

  // 未登录
  assert.equal((await call('GET')).statusCode, 401);

  // 免密钥模式：所有登录用户都能生成
  const status = await call('GET', token('b'));
  const state = JSON.parse(status.data);
  assert.equal(state.free, true);
  assert.equal(state.canGenerate, true);
  assert.equal(state.canEditKey, true);
  assert.equal(JSON.stringify(state).includes('sk-'), false);

  const made = await call('POST', token('b'), { prompt: '狐狸', size: '1024x1024' });
  assert.equal(made.statusCode, 200);
  assert.equal(made.headers['content-type'], 'image/png');
  assert.ok(Buffer.from(made.data).equals(png));

  // 每日 5 次上限
  for (let i = 0; i < 4; i++) assert.equal((await call('POST', token('b'), { prompt: 'p' + i })).statusCode, 200);
  assert.equal((await call('POST', token('b'), { prompt: 'six' })).statusCode, 429);

  // bob（非管理员）首次配置密钥是允许的
  const saved = await call('POST', token('b'), { action: 'key', key: 'sk-live', base: 'https://image.test' });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(JSON.parse(saved.data).models, ['img-a', 'img-b']);
  assert.ok(secrets.has('image'));

  // 配置后：其他普通用户不能再改，配置者本人和管理员可以
  assert.equal((await call('POST', token('c'), { action: 'key', key: 'sk-hack' })).statusCode, 403);
  assert.equal((await call('POST', token('b'), { action: 'key', key: 'sk-live' })).statusCode, 200);
  assert.equal((await call('POST', token('a'), { action: 'key', key: 'sk-live', base: 'https://image.test' })).statusCode, 200);

  for (const [prompt, code] of [['busy',429],['invalid',502]]) {
    const failed = await call('POST',token('c'),{prompt});
    assert.equal(failed.statusCode,code);
    assert.match(JSON.parse(failed.data).error,/站内次数已退回/);
  }
  for (const [prompt,left] of [['binary','4'],['inline','3']]) {
    const result = await call('POST',token('c'),{prompt});
    assert.equal(result.statusCode,200);
    assert.equal(result.headers['x-quota-left'],left);
    assert.deepEqual(result.data,png);
  }
  // 配置后走付费通道，且模型可选
  const paid = await call('POST', token('c'), { prompt: '图', model: 'img-b' });
  assert.equal(paid.statusCode, 200);
  assert.equal(decodeURIComponent(paid.headers['x-image-model']), 'img-b');
  assert.equal(paid.headers['x-image-source'], 'key');

  // 参考图在付费模式下可用
  assert.equal((await call('POST', token('c'), { prompt: '改', reference: png.toString('base64') })).statusCode, 200);

  // 状态里依旧不含密钥明文
  const after = await call('GET', token('a'));
  assert.equal(JSON.parse(after.data).free, false);
  assert.equal(after.data.includes('sk-live'), false);
});

test('模型名做了白名单校验，非法值不会进上游请求', async t => {
  t.mock.method(globalThis, 'fetch', async (address, opts = {}) => {
    const u = new URL(address);
    const eq = k => u.searchParams.get(k)?.slice(3);
    if (u.pathname.endsWith('/mb_sessions')) return json([{ name: 'bob', token: eq('token') }]);
    if (u.pathname.endsWith('/mb_users')) return json([{ name: 'bob', profile: 'bob-prof', admin: false }]);
    if (u.pathname.endsWith('/mb_secrets')) return json([]);
    if (u.pathname.endsWith('/mb_meta')) return json([]);
    if (u.pathname.endsWith('/mb_prefs')) {
      if (opts.method === 'POST') return new Response(null, { status: 204 });
      return json([]);
    }
    if (u.host === 'image.pollinations.ai') {
      if (u.pathname === '/models') return json(['flux']);
      return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }
    assert.fail('unexpected ' + u.href);
  });

  const res = await call('POST', token('b'), { prompt: 'x', model: '../../../etc/passwd' });
  assert.equal(res.statusCode, 200);
  assert.equal(decodeURIComponent(res.headers['x-image-model']), 'flux');
});

test('上游把图放在别的 CDN 域名也能取回，内网地址仍然被拦', async t => {
  const secrets = new Map();
  let mode = 'cdn';
  t.mock.method(globalThis, 'fetch', async (address, opts = {}) => {
    const u = new URL(address);
    const eq = k => u.searchParams.get(k)?.slice(3);
    if (u.pathname.endsWith('/mb_sessions')) return json([{ name: 'dora', token: eq('token') }]);
    if (u.pathname.endsWith('/mb_users')) return json([{ name: 'dora', profile: 'p', admin: true }]);
    if (u.pathname.endsWith('/mb_secrets')) {
      if (opts.method === 'POST') { const row = JSON.parse(opts.body); secrets.set(row.name, row); return new Response(null, { status: 204 }); }
      if (opts.method === 'DELETE') { secrets.clear(); return new Response(null, { status: 204 }); }
      const row = secrets.get(eq('name'));
      return json(row ? [{ provider: row.provider, secret: row.secret, updated_at: null }] : []);
    }
    if (u.pathname.endsWith('/mb_meta')) return json([]);
    if (u.pathname.endsWith('/mb_prefs')) {
      if (opts.method === 'POST') return new Response(null, { status: 204 });
      return json([]);
    }
    if (u.host === 'image.test') {
      if (u.pathname.endsWith('/models')) return json({ data: [{ id: 'img-a' }] });
      const url = mode === 'cdn' ? 'https://cdn.relay-cdn.com/out/a.png' : 'https://127.0.0.1/a.png';
      return json({ data: [{ url }] });
    }
    if (u.host === 'cdn.relay-cdn.com') return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
    assert.fail('unexpected ' + u.href);
  });

  const saved = await call('POST', token('d'), { action: 'key', key: 'sk-live', base: 'https://image.test' });
  assert.equal(saved.statusCode, 200);

  const ok = await call('POST', token('d'), { prompt: '猫' });
  assert.equal(ok.statusCode, 200);
  assert.ok(Buffer.from(ok.data).equals(png));

  mode = 'internal';
  const blocked = await call('POST', token('d'), { prompt: '猫' });
  assert.equal(blocked.statusCode, 502);
  assert.match(JSON.parse(blocked.data).error, /内网或 IP/);
});
