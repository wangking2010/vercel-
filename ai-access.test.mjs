import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as crypto from "node:crypto";
import * as net from "node:net";

const ROOT = new URL("./", import.meta.url);
async function fixture(overrides = {}) {
  const env = { SITE_TOKEN: "mock-site-secret", AI_API_KEY: "mock-server-key", AI_BASE_URL: "https://trusted.example/v1", ...overrides };
  const calls = [];
  const context = vm.createContext({
    process: { env }, Buffer, URL, AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.equal(options.redirect, "error", "所有 AI 请求都必须禁止重定向");
      if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "test-model" }] }));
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
  const check = await load(new URL("api/check.js", ROOT));
  await chat.link(link);
  await check.link(link);
  await chat.evaluate();
  await check.evaluate();
  return {
    calls, context,
    async invoke(endpoint, { token = env.SITE_TOKEN, body, method = "POST", headers = {} } = {}) {
      const req = { method, headers: { ...(token === undefined ? {} : { "x-site-token": token }), ...headers }, body: body === undefined ? { config: { model: "test-model" }, messages: [{ role: "user", content: "你好" }] } : body };
      const res = {
        statusCode: 200, headers: {}, chunks: [],
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[name] = value; },
        json(value) { this.data = value; return this; },
        write(value) { this.chunks.push(String(value)); }, end() { this.ended = true; }
      };
      await (endpoint === "chat" ? chat : check).namespace.default(req, res);
      return res;
    }
  };
}

for (const endpoint of ["chat", "check"]) {
  test(`${endpoint}：未配置站点口令时改用记忆宝登录态，未登录则拒绝`, async () => {
    const f = await fixture({ SITE_TOKEN: undefined });
    for (const api_key of ["", "mock-own-key"]) {
      const r = await f.invoke(endpoint, { body: { config: { api_key } } });
      assert.equal(r.statusCode, 401);
      assert.match(r.data.error, /记忆宝账号登录/);
    }
    assert.equal(f.calls.length, 0);
  });
  test(`${endpoint}：错误、空、缺失及重复口令在访问上游前拒绝`, async () => {
    const f = await fixture();
    for (const token of ["wrong", "", ["mock-site-secret", "wrong"]]) {
      const r = await f.invoke(endpoint, { token, body: { config: { api_key: "mock-own-key" } } });
      assert.equal(r.statusCode, 401);
    }
    const r = await f.invoke(endpoint, { headers: { "x-site-token": undefined } });
    assert.equal(r.statusCode, 401);
    assert.equal(f.calls.length, 0);
  });
  test(`${endpoint}：正确口令只向可信接口发送服务器 Key`, async () => {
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

test("前端：首次提示、会话保存、401 清除、跨域拒绝且不写入 URL", async () => {
  const values = new Map(), calls = [];
  let prompts = 0, status = 200;
  const window = {
    prompt() { prompts++; return "mock-site-secret"; },
    async fetch(input, init) { calls.push({ input, init }); return { status }; }
  };
  const context = vm.createContext({ window, URL, Headers, location: { href: "https://site.example/chat.html", origin: "https://site.example" }, sessionStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) } });
  vm.runInContext(await readFile(new URL("assets/ai-access.js", ROOT), "utf8"), context);
  await window.SiteAI.fetch("/api/chat", { method: "POST" });
  await window.SiteAI.fetch("/api/check", { method: "POST" });
  assert.equal(prompts, 1);
  assert.equal(values.get("site_ai_token_v1"), "mock-site-secret");
  for (const call of calls) {
    assert.equal(call.init.headers.get("x-site-token"), "mock-site-secret");
    assert.ok(!call.input.includes("mock-site-secret"));
    assert.equal(call.init.redirect, "error");
  }
  await assert.rejects(() => window.SiteAI.fetch("https://other.example/api/chat"), /仅能发送/);
  status = 401;
  await window.SiteAI.fetch("/api/chat");
  assert.equal(values.size, 0);
  status = 200;
  await window.SiteAI.fetch("/api/check");
  assert.equal(prompts, 2);
});

test("游戏：实际叙事、chat/check 透传均注入口令，自定义地址不被静默忽略", async () => {
  const accessSource = await readFile(new URL("assets/ai-access.js", ROOT), "utf8");
  const gameSource = await readFile(new URL("pages/creator/local-api.js", ROOT), "utf8");
  const calls = [], values = new Map();
  const state = { status: "active", world: { expanded: "测试世界" }, history: [] };
  const config = { model: "test-model", baseUrl: "https://other.example/v1" };
  values.set("creator_save_v1", JSON.stringify(state));
  values.set("creator_ai_cfg_v1", JSON.stringify(config));
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const window = {
    Engine: { action: () => ({ state, text: "规则结果" }) },
    addEventListener() {}, prompt: () => "mock-site-secret",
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
  for (const call of calls) assert.equal(call.init.headers.get("x-site-token"), "mock-site-secret");
  const payload = JSON.parse(calls[2].init.body);
  assert.equal(payload.config.base_url, "https://other.example/v1");
  assert.equal(payload.config.api_key, undefined);
});

test("前端：聊天两个入口和游戏入口均接入共享鉴权", async () => {
  const html = await readFile(new URL("chat.html", ROOT), "utf8");
  const game = await readFile(new URL("pages/creator/local-api.js", ROOT), "utf8");
  assert.match(html, /src="assets\/ai-access\.js"/);
  assert.match(html, /SiteAI\.fetch\("\/api\/chat"/);
  assert.match(html, /SiteAI\.fetch\("\/api\/check"/);
  assert.match(game, /window\.SiteAI\.fetch\(input, init, realFetch\)/);
  assert.match(game, /await aiFetch\("\/api\/chat"/);
  assert.match(game, /path === "\/api\/check"\) return aiFetch/);
  assert.match(game, /c\.baseUrl !== siteApiBase\(\)/);
});
