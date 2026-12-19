// 朗读链路的结构性测试：不需要联网，保证「前端有兜底、服务端有白名单、路由挂得上」
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ROOT = new URL("./", import.meta.url);
const read = (p) => readFile(new URL(p, ROOT), "utf8");

test("语音合成挂在已有函数上，不新增 Serverless Function", async () => {
  const vercel = JSON.parse(await read("vercel.json"));
  const rule = vercel.rewrites.find((r) => r.source === "/api/tts");
  assert.ok(rule, "缺少 /api/tts 重写");
  assert.equal(rule.destination, "/api/chat?tts=1");

  const chat = await read("api/chat.js");
  assert.match(chat, /handleTts/);
  // 必须在鉴权之前分流，否则 tts 拿不到自己的 401 文案
  assert.ok(chat.indexOf("handleTts(req, res)") < chat.indexOf("prepareAccess(req, res"), "tts 分支应在鉴权之前");
});

test("服务端只接受白名单音色与合法语速", async () => {
  const src = await read("lib/tts.js");
  assert.match(src, /const VOICES = new Set\(\[/);
  assert.match(src, /zh-CN-XiaoxiaoNeural/);
  assert.match(src, /const RATE_RE = \/\^\[\+-\]/);
  assert.match(src, /VOICES\.has\(String\(body\.voice\)\)/, "音色必须走白名单");
  assert.match(src, /RATE_RE\.test\(String\(body\.rate/, "语速必须校验格式");
  // SSML 里的文字必须转义，否则用户输入能注入标签
  assert.match(src, /replace\(\/&\/g, "&amp;"\)/);
});

test("未登录请求被拒，且不泄露内部细节", async () => {
  const src = await read("lib/tts.js");
  assert.match(src, /const user = await identity\(req\);/);
  assert.match(src, /res\.status\(401\)\.json\(\{ error: "请先用记忆宝账号登录" \}\)/);
  assert.match(src, /const MAX_TEXT = 600;/);
  assert.doesNotMatch(src, /console\.log\(process\.env/, "不要把密钥类环境变量打日志");
});

test("前端优先神经网络语音，接口失败才退回浏览器发音", async () => {
  const src = await read("assets/live2d-girl.js");
  assert.match(src, /requestTts\("\/api\/tts", init\)/);
  assert.match(src, /requestTts\("\/api\/chat\?tts=1", init\)/, "缺少重写失效时的直连兜底");
  assert.match(src, /function speakLocal\(text\)/, "缺少兜底发音");
  assert.match(src, /\.catch\(function \(\) \{ speakLocal\(text\); \}\)/, "接口失败必须兜底");
  assert.match(src, /speechSynthesis\.speak/);
  // 每个角色应当有自己的音色，否则 13 个角色同一个嗓子
  const voices = src.match(/voice: "zh-[A-Za-z]+-[A-Za-z]+Neural"/g) || [];
  assert.ok(voices.length >= 8, "角色音色表太少：" + voices.length);
});
