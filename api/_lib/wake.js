// GET|POST /api/wake —— 确保 Open WebUI（跑在 GitHub Codespace 上）处于运行状态
//
// Codespace 闲置 30 分钟会自己停机，停机后 <name>-8080.app.github.dev 直接 502。
// 这里用 GitHub REST API 查状态、必要时调 start 把它叫醒，前端拿到状态再决定跳不跳。
//
// 需要的环境变量：
//   OPENWEBUI_PUBLIC_URL  https://<codespace 名>-8080.app.github.dev
//   CODESPACES_TOKEN      带 codespace 权限的 classic PAT（只存在服务端）
//   CODESPACE_NAME        可选，不填就从上面的域名里推
//
// 设计约束：
//   1. 只在「点开 Open WebUI 入口」时唤醒，不在每个页面偷偷唤醒——那会把核时烧光。
//   2. 启动请求做实例内节流，避免一个人连点五次发五个 start。
//   3. 任何一步失败都返回可读原因，前端降级回站内 AI 页，不留白屏。

const DEFAULT_PUBLIC_URL = "https://bookish-spoon-75wxwq6v6ggcrjjp-8080.app.github.dev";
const PUBLIC_URL = (process.env.OPENWEBUI_PUBLIC_URL || DEFAULT_PUBLIC_URL).trim().replace(/\/+$/, "");
const TOKEN = (process.env.CODESPACES_TOKEN || "").trim();
const API = "https://api.github.com";
const HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "liangyu-site"
};

let lastStartAt = 0;          // 上次发 start 的时间，用于节流
const START_COOLDOWN = 20000; // 20 秒内不重复发

/** 从 https://flat-panda-1234-8080.app.github.dev 反推 codespace 名 */
function codespaceName() {
  const explicit = (process.env.CODESPACE_NAME || "").trim();
  if (explicit) return explicit;
  const m = /^https:\/\/(.+?)-\d+\.app\.github\.dev$/.exec(PUBLIC_URL);
  return m ? m[1] : "";
}

function json(res, status, payload) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.status(status).end(JSON.stringify(payload));
}

/**
 * 服务器端探活：直接打 Open WebUI 自己的 /api/config。
 * 实测判据（很干净）：
 *   码空间在跑 -> 200 + JSON {"status":true,...}
 *   停机/端口私有 -> 401 且空响应
 *   已被删除/地址变了 -> 404
 * 没配令牌时靠它说实话，不再赌一把把访客甩进 404。
 */
async function probePublic() {
  const base = PUBLIC_URL.replace(/\/+$/, "");
  try {
    const r = await fetch(base + "/api/config", {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": HEADERS["User-Agent"], Accept: "application/json" },
      signal: AbortSignal.timeout(9000)
    });
    const text = await r.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
    const dbg = { status: r.status, len: text.length, head: text.slice(0, 120).replace(/\s+/g, " ") };
    if (r.ok && body && body.status === true) return { alive: true, debug: dbg };
    if (r.ok && /Open WebUI/i.test(text)) return { alive: true, debug: dbg };
    if (r.status === 401 || r.status === 403) {
      return { alive: false, reason: "码空间在停机，或 8080 端口被打回了私有（GitHub 只回 401）。先叫醒并恢复公开，再回来刷新。", debug: dbg };
    }
    if (r.status === 404) {
      return { alive: false, reason: "码空间已停机（停机后 GitHub 对这个地址只回 404）。先叫醒它，再回来刷新。", debug: dbg };
    }
    return { alive: false, reason: "端口没应答，容器可能还在启动。等一分钟再刷新。", debug: dbg };
  } catch (error) {
    return { alive: false, reason: "探活超时或网络异常，可能正在启动。", debug: { error: String((error && error.message) || error) } };
  }
}

async function gh(path, init = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: { ...HEADERS, Authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) },
    signal: AbortSignal.timeout(9000)
  });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
  return { ok: r.ok, status: r.status, body, text: text.slice(0, 300) };
}

/** GitHub 的码空间状态映射成人话 */
function normalize(state) {
  const s = String(state || "").toLowerCase();
  if (s === "available") return "running";
  if (["starting", "provisioning", "queued", "pending"].includes(s)) return "starting";
  if (["shutdown", "stopped"].includes(s)) return "asleep";
  return "unknown";
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { ok: false, error: "Method Not Allowed" });
  }

  if (!PUBLIC_URL) {
    return json(res, 200, {
      ok: true, state: "unconfigured", url: "",
      message: "还没配置 OPENWEBUI_PUBLIC_URL，Open WebUI 没有公开地址。"
    });
  }

  const name = codespaceName();
  if (!TOKEN || !name) {
    // 没令牌 -> 不能替你按 Start，但可以探活，把真实状态告诉你
    const probe = await probePublic();
    if (probe.alive) {
      return json(res, 200, {
        ok: true, state: "running", url: PUBLIC_URL, codespace: name,
        message: "Open WebUI 已在线。第一次进可能看到 GitHub 的一次性提示页，点 Continue 即可。"
      });
    }
    return json(res, 200, {
      ok: true, state: "down", url: PUBLIC_URL, codespace: name,
      wakeUrl: "https://github.com/codespaces",
      message: probe.reason || "码空间停着（闲置会自动停机），需要先叫醒它。",
      debug: probe.debug
    });
  }

  try {
    const info = await gh(`/user/codespaces/${encodeURIComponent(name)}`);
    if (!info.ok) {
      const hint = info.status === 401 || info.status === 403
        ? "令牌无效或没有 codespace 权限（classic PAT 要勾 codespace）。"
        : info.status === 404
          ? "令牌对应的账号下找不到这个码空间，名字可能不对。"
          : `GitHub 返回 ${info.status}`;
      return json(res, 200, { ok: false, state: "error", url: PUBLIC_URL, codespace: name, message: hint });
    }

    // 已停机 -> 叫醒
    let state = normalize(info.body?.state);
    if (state === "asleep") {
      if (Date.now() - lastStartAt < START_COOLDOWN) {
        state = "starting";
      } else {
        lastStartAt = Date.now();
        const started = await gh(`/user/codespaces/${encodeURIComponent(name)}/start`, { method: "POST" });
        if (!started.ok) {
          return json(res, 200, {
            ok: false, state: "error", url: PUBLIC_URL, codespace: name,
            message: `唤醒失败（${started.status}）：${started.text || "未知原因"}`
          });
        }
        state = "starting";
      }
    }

    const eta = state === "starting" ? 75 : 0;
    const message = {
      running: "Open WebUI 已在线，正在进入。",
      starting: "码空间正在启动，通常 1～2 分钟，别关这个页面。",
      asleep: "码空间停着，正在叫醒它。",
      unknown: "状态未知，直接试试看。"
    }[state] || "状态未知，直接试试看。";

    return json(res, 200, { ok: true, state, url: PUBLIC_URL, codespace: name, eta, message });
  } catch (error) {
    return json(res, 200, {
      ok: false, state: "error", url: PUBLIC_URL, codespace: name,
      message: "连 GitHub 失败：" + (error?.message || "网络异常")
    });
  }
}
