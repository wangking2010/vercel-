// 微软 Edge 神经网络语音（免密钥通道）的中转实现。
// 作为共享模块挂在 /api/chat?tts=1 上（Hobby 计划的函数数量已到上限，不能新增函数）。
// 把文字交给微软 Edge 的神经网络语音合成（免密钥通道），返回 mp3。
//
// 为什么要在服务端做：
//   · 浏览器直连要满足 Origin/UA 校验，而且国内网络经常握手失败；
//   · 令牌（Sec-MS-GEC）要用新版算法，放前端等于公开算法细节；
//   · 服务端只回音频字节，前端拿到就能播，不需要任何第三方 JS。
//
// 请求体：{ text, voice?, rate?, pitch? }
// 响应：audio/mpeg（失败时 JSON { error }）

import https from "node:https";
import crypto from "node:crypto";
import { secMsGecV2, EDGE_TTS_VERSION_STRING, EDGE_TTS_CLIENT_TOKEN } from "../assets/edge-tts.js";
import { identity } from "../memory-box/lib/auth.js";

const WS_HOST = "speech.platform.bing.com";
const WS_PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
const CLIENT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const MAX_TEXT = 600;
const TIMEOUT_MS = 20000;
const DBG = !!process.env.TTS_DEBUG;
const dbg = (...a) => { if (DBG) console.log("[tts]", ...a); };

/* 只允许这把名单里的声音，避免 voice 字符串被拼进 SSML 后出问题 */
const VOICES = new Set([
  "zh-CN-XiaoxiaoNeural",
  "zh-CN-XiaoyiNeural",
  "zh-CN-YunxiNeural",
  "zh-CN-YunxiaNeural",
  "zh-CN-YunyangNeural",
  "zh-CN-YunjianNeural",
  "zh-CN-liaoning-XiaobeiNeural",
  "zh-CN-shaanxi-XiaoniNeural",
  "zh-TW-HsiaoChenNeural",
  "zh-TW-YunJheNeural",
  "zh-HK-HiuMaanNeural",
  "zh-HK-WanLungNeural",
  "ja-JP-NanamiNeural",
  "en-US-AriaNeural",
  "en-US-GuyNeural"
]);

const RATE_RE = /^[+-]\d{1,3}%$/;

function escapeXml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/* ---------- 最小 WebSocket 客户端（只够本场景用） ---------- */

function encodeFrame(payload, opcode) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const mask = crypto.randomBytes(4);
  const len = data.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) body[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

/** 从缓冲里按需切出完整帧；返回 { frames, rest } */
function takeFrames(buf) {
  const frames = [];
  let offset = 0;
  for (;;) {
    if (buf.length - offset < 2) break;
    const b0 = buf[offset];
    const b1 = buf[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = offset + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      const big = buf.readBigUInt64BE(p);
      if (big > 0x3ffffffn) throw new Error("frame too large");
      len = Number(big);
      p += 8;
    }
    let maskKey = null;
    if (masked) {
      if (buf.length - p < 4) break;
      maskKey = buf.subarray(p, p + 4);
      p += 4;
    }
    if (buf.length - p < len) break;
    let payload = buf.subarray(p, p + len);
    if (maskKey) {
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= maskKey[i & 3];
    }
    frames.push({ fin, opcode, payload });
    offset = p + len;
  }
  return { frames, rest: buf.subarray(offset) };
}

export function synthesize({ text, voice, rate, pitch }) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID().replace(/-/g, "");
    const connectionId = crypto.randomUUID().replace(/-/g, "");
    const url =
      `https://${WS_HOST}${WS_PATH}?TrustedClientToken=${EDGE_TTS_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGecV2()}&Sec-MS-GEC-Version=${EDGE_TTS_VERSION_STRING}` +
      `&ConnectionId=${connectionId}`;

    const chunks = [];
    let settled = false;
    let fragOpcode = 0;
    let fragParts = [];

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.destroy(); } catch (_) {}
      if (err) return reject(err);
      if (!chunks.length) return reject(new Error("语音服务没有返回音频"));
      resolve(Buffer.concat(chunks));
    };

    const req = https.request({
      method: "GET",
      host: WS_HOST,
      path: url.slice(`https://${WS_HOST}`.length),
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"),
        Origin: "https://edge.microsoft.com",
        "User-Agent": CLIENT_UA,
        "Accept-Encoding": "identity"
      }
    });

    let socket = null;
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => finish(new Error("语音合成超时")), TIMEOUT_MS);

    req.on("upgrade", (res, sock, head) => {
      socket = sock;
      dbg("upgrade 101", res.statusCode);
      /* 二进制消息的格式：前 2 字节 = 头部长度，随后是头部文本，再往后是音频字节 */
      const handleMessage = (buf) => {
        if (buf.length < 2) return;
        const hlen = buf.readUInt16BE(0);
        if (hlen < 4 || buf.length < 2 + hlen) return;
        const header = buf.subarray(2, 2 + hlen).toString("utf8");
        const body = buf.subarray(2 + hlen);
        dbg("msg", header.replace(/\r?\n/g, " | ").slice(0, 120), "body=", body.length);
        if (/Path:\s*audio/i.test(header)) {
          if (body.length) chunks.push(Buffer.from(body));
        } else if (/Path:\s*turn\.end/i.test(header)) {
          finish(null);
        }
      };

      const onChunk = (data) => {
        dbg("chunk", data.length, data.subarray(0, 16).toString("hex"));
        buffer = buffer.length ? Buffer.concat([buffer, data]) : data;
        let parsed;
        try {
          parsed = takeFrames(buffer);
        } catch (e) {
          return finish(e);
        }
        dbg("frames", parsed.frames.length, "rest", parsed.rest.length);
        buffer = parsed.rest;
        for (const f of parsed.frames) {
          if (f.opcode === 0x9) {
            try { sock.write(encodeFrame(f.payload, 0xa)); } catch (_) {}
            continue;
          }
          if (f.opcode === 0x8) return finish(null);
          if (f.opcode === 0xa) continue;

          if (f.opcode === 0x1 || f.opcode === 0x2) fragOpcode = f.opcode;
          fragParts.push(f.payload);
          if (!f.fin) continue;
          const whole = fragParts.length === 1 ? fragParts[0] : Buffer.concat(fragParts);
          fragParts = [];
          if (fragOpcode === 0x2) {
            handleMessage(whole);
          } else {
            /* 文本帧：turn.start / turn.end 之类的控制消息走这里 */
            const text = whole.toString("utf8");
            dbg("text", text.replace(/\r?\n/g, " | ").slice(0, 100));
            if (/Path:\s*turn\.end/i.test(text)) finish(null);
          }
        }
      };

      sock.on("data", onChunk);
      sock.on("error", (e) => finish(e));
      sock.on("close", () => finish(null));

      if (head && head.length) onChunk(head);

      const config =
        `X-RequestId:${requestId}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
                outputFormat: OUTPUT_FORMAT
              }
            }
          }
        });
      const ssml =
        `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n` +
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
        `<voice name='${voice}'><prosody rate='${rate}' pitch='${pitch}'>${escapeXml(text)}</prosody></voice></speak>`;

      const w1 = sock.write(encodeFrame(config, 0x1));
      const w2 = sock.write(encodeFrame(ssml, 0x1));
      dbg("wrote", w1, w2, "readable", sock.readable, "writable", sock.writable);
    });

    req.on("response", (res) => {
      dbg("response", res.statusCode);
      // 没拿到 101：把状态码带出来，方便排查
      finish(new Error(`语音服务握手失败（HTTP ${res.statusCode}）`));
    });
    req.on("error", (e) => finish(e));
    req.end();
  });
}

/* ---------- 入口 ---------- */

export async function handleTts(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "只支持 POST" });
  }

  const user = await identity(req);
  if (!user) return res.status(401).json({ error: "请先用记忆宝账号登录" });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  if (!body || typeof body !== "object") return res.status(400).json({ error: "请求格式不正确" });

  const text = String(body.text || "").replace(/\s+/g, " ").trim();
  if (!text) return res.status(400).json({ error: "缺少要朗读的文字" });
  if (text.length > MAX_TEXT) return res.status(400).json({ error: `一次最多朗读 ${MAX_TEXT} 个字` });

  const voice = VOICES.has(String(body.voice)) ? String(body.voice) : "zh-CN-XiaoxiaoNeural";
  const rate = RATE_RE.test(String(body.rate || "")) ? String(body.rate) : "+0%";
  const pitch = RATE_RE.test(String(body.pitch || "")) ? String(body.pitch) : "+0%";

  try {
    const audio = await synthesize({ text, voice, rate, pitch });
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(audio.length));
    return res.status(200).end(audio);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err).slice(0, 160);
    console.error("[tts]", msg);
    return res.status(502).json({ error: "语音合成失败：" + msg });
  }
}
