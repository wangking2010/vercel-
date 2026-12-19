import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as crypto from "node:crypto";
import * as net from "node:net";
import { EventEmitter } from 'node:events';

const ROOT = new URL("./", import.meta.url);
const SESSION = "a".repeat(64);
async function fixture(overrides = {}, audit = [], upstream, timers = setTimeout) {
  const env = {
    AI_API_KEY: "mock-server-key",
    AI_BASE_URL: "https://trusted.example/v1",
    SUPABASE_URL: "https://db.example",
    SUPABASE_SERVICE_ROLE_KEY: "mock-service-key",
    ...overrides
  };
  const calls = [];
  const context = vm.createContext({
    process: { env }, Buffer, URL, AbortController, AbortSignal, setTimeout: timers, clearTimeout, setInterval, clearInterval,
    fetch: async (url, options = {}) => {
      const href = String(url);
      // 记忆宝登录态校验走 Supabase REST，这里固定成“已登录 tester”
      if (href.includes("/rest/v1/mb_sessions")) return new Response(JSON.stringify([{ token: SESSION, name: "tester" }]));
      if (href.includes("/rest/v1/mb_users")) return new Response(JSON.stringify([{ name: "tester", profile: "tester-1", admin: false, advanced: false, disabled: false }]));
      if (href.includes('/rest/v1/mb_meta') && options.method === 'POST') audit.push(JSON.parse(options.body));
      if (href.includes("/rest/v1/")) return new Response("[]");
      if (upstream) return upstream(options.body ? JSON.parse(options.body) : null, options, href);
      calls.push({ url, options });
      assert.equal(options.redirect, "error", "所有 AI 请求都必须禁止重定向");
      if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "test-model" }] }));
      if (JSON.parse(options.body).stream) return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
      return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
    }
  });
  const modules = new Map();
  const dns = { lookup: async host => [{ address: host === "private.example" ? "10.1.2.3" : "93.184.216.34", family: 4 }] };
  async function load(url) {
    if (!modules.has(url.href)) modules.set(url.href, readFile(url, "utf8").then(source => new vm.SourceTextModule(source, { context, identifier: url.href })));
    return modules.get(url.href);
  }
  const builtins = new Map();
  async function link(specifier, parent) {
    if (!specifier.startsWith("node:")) return load(new URL(specifier, parent.identifier));
    if (!builtins.has(specifier)) builtins.set(specifier, (async () => {
      const builtin = { "node:crypto": crypto, "node:net": net, "node:dns/promises": dns }[specifier] || await import(specifier);
      const names = Object.keys(builtin);
      return new vm.SyntheticModule(names, function () { for (const name of names) this.setExport(name, builtin[name]); }, { context });
    })());
    return builtins.get(specifier);
  }
  const chat = await load(new URL("api/chat.js", ROOT));
  const check = await load(new URL("api/ops.js", ROOT));
  await chat.link(link);
  await check.link(link);
  await chat.evaluate();
  await check.evaluate();
  return {
    calls, context,
    async invoke(endpoint, { auth = SESSION, body, method = "POST", headers = {}, onWrite } = {}) {
      const req = { url: endpoint === "chat" ? "/api/chat" : "/api/ops?__p=check", method, headers: { ...(auth ? { authorization: "Bearer " + auth } : {}), ...headers }, body: body === undefined ? { config: { model: "test-model" }, messages: [{ role: "user", content: "你好" }] } : body };
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200, headers: {}, chunks: [],
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[name] = value; },
        json(value) { this.data = value; return this; },
        write(value) { this.chunks.push(String(value)); onWrite?.(this); }, end() { this.ended = this.writableEnded = true; }
      });
      await (endpoint === "chat" ? chat : check).namespace.default(req, res);
      return res;
    }
  };
}

test('聊天审计：上游不接受 usage 选项时兼容重试，逐次计量', async () => {
  const rows = [];
  const f = await fixture({AI_PRICES_CNY: '{"default:test-model":{"input":1,"output":2}}'}, rows, body =>
    body.stream_options ? new Response('unsupported stream_options', {status:400}) :
      new Response('data: {"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\ndata: [DONE]\n\n'));
  const r = await f.invoke('chat');
  assert.equal(r.statusCode,200); assert.equal(rows.length,2);
  assert.equal(rows[0].v.status,'retry-400'); assert.equal(rows[0].v.cny,null);
  assert.equal(rows[1].v.total,120); assert.equal(rows[1].v.cny,0.00014);
  assert.equal(r.headers['X-Attempts'], '2');
  assert.ok(rows.every(({v}) => v.request_id === r.headers['X-Request-Id']));
  assert.notEqual(rows[0].v.attempt_id, rows[1].v.attempt_id);
});

test('模型回退保持请求关联，实际模型独立计价，429 不再重试', async () => {
  const rows = [];
  const f = await fixture({AI_PRICES_CNY: '{"default:resolved-v2":{"input":2,"output":1}}'}, rows, body => {
    if (body.model === 'test-model') return new Response('missing', {status:404});
    return new Response('data: {"model":"resolved-v2","usage":{"input_tokens":20,"output_tokens":10}}\n\ndata: [DONE]\n\n');
  });
  const r = await f.invoke('chat');
  assert.equal(r.headers['X-Attempts'], '2');
  assert.deepEqual(rows.map(({v}) => v.request_id), Array(2).fill(r.headers['X-Request-Id']));
  assert.equal(rows[1].v.requested_model, 'test-model');
  assert.equal(rows[1].v.attempted_model, 'gemini-flash-latest');
  assert.equal(rows[1].v.actual_model, 'resolved-v2');
  assert.equal(rows[1].v.cost_cny_pico, '50000000');
  const quota = [];
  const q = await fixture({}, quota, () => new Response('private upstream body', {status:429}));
  assert.equal((await q.invoke('chat')).statusCode, 429);
  assert.equal(quota.length, 1);
});

for (const reason of ['cancelled', 'idle', 'timeout', 'network']) {
  test(`流式 ${reason} 只记一次且不切模型`, async () => {
    const rows = [];
    let outerSignal;
    const f = await fixture({}, rows, (_, {signal}) => {
      outerSignal = signal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n'));
          signal.addEventListener('abort', () => controller.error(signal.reason), {once:true});
        },
        pull(controller) { if (reason === 'network') controller.error(new Error('network down')); }
      }));
    }, (fn, ms) => setTimeout(fn, (reason === 'idle' && ms === 20000) || (reason === 'timeout' && ms > 50000) ? 5 : ms));
    const r = await f.invoke('chat', {onWrite(res) {
      if (reason === 'cancelled') { res.destroyed = true; res.emit('close'); }
    }});
    assert.equal(r.headers['X-Attempts'], '1');
    assert.equal(rows.length, 1); assert.equal(rows[0].v.status, reason);
    assert.equal(outerSignal.aborted, true);
    assert.equal(!!r.ended, reason !== 'cancelled');
    assert.equal(rows[0].v.total_tokens, null);
  });
}

for (const endpoint of ["chat", "check"]) {
  test(`${endpoint}：没有记忆宝登录态时直接拒绝`, async () => {
    const f = await fixture();
    for (const auth of ["", null, "not-a-session"]) {
      const r = await f.invoke(endpoint, { auth, body: { config: { api_key: "mock-own-key" } } });
      assert.equal(r.statusCode, 401, String(auth));
      assert.match(r.data.error, /记忆宝账号登录/);
    }
    assert.equal(f.calls.length, 0);
  });
  test(`${endpoint}：已登录且使用服务器 Key 时只向可信接口发送`, async () => {
    const f = await fixture();
    const r = await f.invoke(endpoint);
    assert.equal(r.statusCode, 200);
    assert.ok(endpoint === "chat" ? r.ended : r.data.ok);
    assert.ok(f.calls.length);
    for (const call of f.calls) {
      assert.ok(call.url.startsWith("https://trusted.example/v1/"));
      assert.equal(call.options.headers.Authorization, "Bearer mock-server-key");
    }
  });
  test(`${endpoint}：自定义 base 无自带 Key 拒绝，不能挪用服务器 Key`, async () => {
    const f = await fixture();
    for (const base_url of ["https://other.example/v1", "https://trusted.example/v2"]) {
      const r = await f.invoke(endpoint, { body: { config: { base_url }, messages: [{ role: "user", content: "你好" }] } });
      assert.equal(r.statusCode, 403);
      assert.match(r.data.error, /自己的 API Key/);
    }
    assert.equal(f.calls.length, 0);
  });
  test(`${endpoint}：自定义公网地址必须仅发送自带 Key`, async () => {
    const f = await fixture();
    const r = await f.invoke(endpoint, { body: { config: { base_url: "https://other.example/v1", api_key: "mock-own-key", model: "test-model" }, messages: [{ role: "user", content: "你好" }] } });
    assert.equal(r.statusCode, 200);
    for (const call of f.calls) {
      assert.ok(call.url.startsWith("https://other.example/v1/"));
      assert.equal(call.options.headers.Authorization, "Bearer mock-own-key");
    }
  });
  test(`${endpoint}：HTTPS、私网、loopback、URL 凭据及 DNS 私网校验`, async () => {
    const f = await fixture();
    for (const base_url of ["http://other.example/v1", "https://127.0.0.1/v1", "https://2130706433/v1", "https://10.0.0.1", "https://172.16.0.1", "https://192.168.1.1", "https://169.254.169.254", "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[fc00::1]", "https://localhost/v1", "https://private.example/v1", "https://user:pass@other.example/v1", "https://other.example/v1?token=secret", "https://other.example/v1#fragment"]) {
      const r = await f.invoke(endpoint, { body: { config: { base_url, api_key: "mock-own-key" } } });
      assert.equal(r.statusCode, 400, base_url);
    }
    assert.equal(f.calls.length, 0);
  });
  test(`${endpoint}：无 Key、JSON 错误和请求体超限返回明确错误`, async () => {
    const f = await fixture({ AI_API_KEY: undefined });
    assert.equal((await f.invoke(endpoint)).statusCode, 503);
    assert.equal((await f.invoke(endpoint, { body: "{" })).statusCode, 400);
    assert.equal((await f.invoke(endpoint, { body: "x".repeat(4 * 1024 * 1024 + 1) })).statusCode, 413);
    assert.equal((await f.invoke(endpoint, { headers: { "content-length": "5000000" } })).statusCode, 413);
    assert.equal(f.calls.length, 0);
  });
}

test("聊天：限制消息条数、文本、图片总量，拒绝远程图片和非法结构", async () => {
  const f = await fixture();
  for (const [messages, status] of [
    [[], 400], [Array(101).fill({ role: "user", content: "a" }), 400],
    [[{ role: "user", content: "中".repeat(45000) }], 413],
    [[{ role: "user", content: [{ type: "image_url", image_url: { url: "https://private.example/image.png" } }] }], 400],
    [[{ role: "user", content: Array(7).fill({ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }) }], 413],
    [[{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(3 * 1024 * 1024) } }] }], 413],
    [[{ role: "user", content: null }], 400], [[{ role: "invalid", content: "a" }], 400]
  ]) assert.equal((await f.invoke("chat", { body: { messages } })).statusCode, status);
  assert.equal(f.calls.length, 0);
  const r = await f.invoke("chat", { body: { messages: [{ role: "user", content: [{ type: "text", text: "图片" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] } });
  assert.equal(r.statusCode, 200);
});

test("所有 models/probe/流式请求使用 redirect:error，重定向拒绝不追随", async () => {
  const f = await fixture();
  const paths = [];
  f.context.fetch = async (url, init) => {
    const href = String(url);
    if (href.includes("/rest/v1/mb_sessions")) return new Response(JSON.stringify([{ token: SESSION, name: "tester" }]));
    if (href.includes("/rest/v1/mb_users")) return new Response(JSON.stringify([{ name: "tester", profile: "tester-1", admin: false, advanced: false, disabled: false }]));
    if (href.includes("/rest/v1/")) return new Response("[]");
    paths.push(url);
    assert.equal(init.redirect, "error");
    throw new TypeError("unexpected redirect");
  };
  await f.invoke("chat");
  await f.invoke("check");
  assert.ok(paths.some(url => url.endsWith("/models")));
  assert.ok(paths.some(url => url.endsWith("/chat/completions")));
  assert.ok(paths.every(url => url.startsWith("https://trusted.example/v1/")));
});

test("前端：只带记忆宝登录态，不再有口令输入，跨域拒绝", async () => {
  const calls = [];
  let prompts = 0;
  const window = {
    prompt() { prompts++; return "should-not-be-asked"; },
    async fetch(input, init) { calls.push({ input, init }); return { status: 200 }; }
  };
  const store = new Map([["mb_token", "b".repeat(64)]]);
  const context = vm.createContext({
    window, URL, Headers,
    location: { href: "https://site.example/chat.html", origin: "https://site.example" },
    localStorage: { getItem: key => store.get(key) || null },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  });
  vm.runInContext(await readFile(new URL("assets/ai-access.js", ROOT), "utf8"), context);
  await window.SiteAI.fetch("/api/chat", { method: "POST" });
  await window.SiteAI.fetch("/api/check", { method: "POST" });
  assert.equal(prompts, 0, "不应该再弹口令框");
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.init.headers.get("Authorization"), "Bearer " + "b".repeat(64));
    assert.equal(call.init.headers.get("x-site-token"), null);
    assert.equal(call.init.redirect, "error");
  }
  await assert.rejects(() => window.SiteAI.fetch("https://other.example/api/chat"), /只能发往本站/);
  store.delete("mb_token");
  await assert.rejects(() => window.SiteAI.fetch("/api/chat"), /记忆宝账号登录/);
});

test("游戏：实际叙事、chat/check 透传均带登录态，自定义地址不被静默忽略", async () => {
  const accessSource = await readFile(new URL("assets/ai-access.js", ROOT), "utf8");
  const gameSource = await readFile(new URL("pages/creator/local-api.js", ROOT), "utf8");
  const calls = [], values = new Map();
  const state = { status: "active", world: { expanded: "测试世界" }, history: [] };
  const config = { model: "test-model", baseUrl: "https://other.example/v1" };
  values.set("creator_save_v1", JSON.stringify(state));
  values.set("creator_ai_cfg_v1", JSON.stringify(config));
  values.set("mb_token", "c".repeat(64));
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const window = {
    Engine: { action: () => ({ state, text: "规则结果" }) },
    addEventListener() {},
    async fetch(input, init) {
      calls.push({ input, init });
      return new Response('data: {"choices":[{"delta":{"content":"测试叙事"}}]}\n\ndata: [DONE]\n\n');
    }
  };
  let context;
  const document = { createElement: () => ({}), head: { appendChild(script) { assert.equal(script.src, "/assets/ai-access.js"); vm.runInContext(accessSource, context); script.onload(); } } };
  context = vm.createContext({ window, document, console, URL, Headers, Response, ReadableStream, TextEncoder, TextDecoder, setTimeout, localStorage: storage, sessionStorage: storage, location: { protocol: "https:", href: "https://site.example/pages/creator/index.html", origin: "https://site.example" } });
  vm.runInContext(gameSource, context);
  await window.fetch("/api/chat", { method: "POST" });
  await window.fetch("/api/check", { method: "POST" });
  const response = await window.fetch("/api/action", { method: "POST", body: "{}" });
  assert.match(await response.text(), /测试叙事/);
  assert.equal(calls.length, 3);
  for (const call of calls) assert.equal(call.init.headers.get("Authorization"), "Bearer " + "c".repeat(64));
  const payload = JSON.parse(calls[2].init.body);
  assert.equal(payload.config.base_url, "https://other.example/v1");
  assert.equal(payload.config.api_key, undefined);
});

test("站内 AI 成为默认入口，Open WebUI 旧链接临时跳转", async () => {
  for (const path of ["home.html", "image.html", "games.html"]) {
    const html = await readFile(new URL(path, ROOT), "utf8");
    assert.match(html, /href="\/ai\.html"/);
    assert.doesNotMatch(html, /href="\/(?:openwebui|chat\.html)/);
  }
  const nav = await readFile(new URL("assets/nav.js", ROOT), "utf8");
  assert.match(nav, /href: "\/ai\.html", label: "AI 对话"/);
  const legacy = await readFile(new URL("chat.html", ROOT), "utf8");
  assert.match(legacy, /http-equiv="refresh" content="0; url=\/ai\.html"/);
  assert.match(legacy, /href="\/ai\.html"/);
  const vercel = JSON.parse(await readFile(new URL("vercel.json", ROOT), "utf8"));
  const ai = await readFile(new URL("ai.html", ROOT), "utf8");
  assert.match(ai, /fetch\("\/api\/chat\?shared=1"/);
  assert.doesNotMatch(ai, /\/api\/(?:openwebui|wake)\b/);
  for (const source of ["/ai", "/ai/", "/chat.html"]) {
    assert.ok(vercel.rewrites.some(r => r.source === source && r.destination === "/ai.html"), source);
  }
  for (const source of ["/openwebui", "/openwebui/"]) {
    assert.ok(vercel.redirects.some(r => r.source === source && r.destination === "/ai.html" && r.permanent === false), source);
    assert.ok(!vercel.rewrites.some(r => r.source === source), source);
  }
  assert.match(await readFile(new URL("openwebui.html", ROOT), "utf8"), /Open WebUI/);
});

test("Open WebUI 跳转只使用配置地址，否则回到站内对话页", async () => {
  const source = await readFile(new URL("api/openwebui.js", ROOT), "utf8");
  for (const [configured, location] of [
    ["https://chat.example.org/", "https://chat.example.org/"],
    ["", "/ai.html"],
    ["http://127.0.0.1:3001/", "/ai.html"]
  ]) {
    const context = vm.createContext({ URL, process: { env: { OPENWEBUI_PUBLIC_URL: configured } } });
    const mod = new vm.SourceTextModule(source, { context });
    await mod.link(() => { throw new Error("Unexpected import"); });
    await mod.evaluate();
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, end(body) { this.body = body; } };
    mod.namespace.default({ method: "GET", headers: { host: "site.example.org" } }, res);
    assert.equal(res.code, 302);
    assert.equal(res.headers.Location, location);
  }
});

test("游戏入口继续使用原有共享鉴权", async () => {
  const game = await readFile(new URL("pages/creator/local-api.js", ROOT), "utf8");
  assert.match(game, /window\.SiteAI\.fetch\(input, init, realFetch\)/);
  assert.match(game, /await aiFetch\("\/api\/chat"/);
  assert.match(game, /path === "\/api\/check"\) return aiFetch/);
  assert.match(game, /c\.baseUrl !== siteApiBase\(\)/);
});
