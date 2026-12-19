/* ============================================================
   1% 造物主 · 本站接入层
   - 规则引擎只负责结算数值（点数 / 天数 / 敌意 / 支点），故事正文一律由本站 AI 生成
   - AI 配置与 AI 对话页共用：ai_provider_pref / ai_model_pref:* / mb_token
   - 存档：登录了就存 Supabase（跨设备），没登录就存本机浏览器
   ============================================================ */
(function () {
  const E = window.Engine;
  if (!E) { console.error("engine.js 没有先加载"); return; }

  const LOCAL_KEY = "creator_save_v1";
  const realFetch = window.fetch.bind(window);
  let accessReady;
  function aiFetch(input, init) {
    if (!accessReady) accessReady = window.SiteAI ? Promise.resolve() : new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/assets/ai-access.js";
      script.onload = resolve;
      script.onerror = () => reject(new Error("无法加载站点 AI 访问组件，请刷新后重试"));
      document.head.appendChild(script);
    }).catch(error => { accessReady = null; throw error; });
    return accessReady.then(() => window.SiteAI.fetch(input, init, realFetch));
  }
  let state = null;

  /* ---------- AI 配置：与 AI 对话页完全共用 ---------- */
  function aiConfig() {
    let provider = "", model = "", token = "";
    try {
      provider = localStorage.getItem("ai_provider_pref") || "";
      model = localStorage.getItem(provider ? "ai_model_pref:" + provider : "ai_model_pref") || "";
      token = localStorage.getItem("mb_token") || "";
    } catch (_) {}
    // 仅在未选择共享配置时兼容旧版地址；不读取旧密钥，仍由站内接口校验。
    let baseUrl = '';
    if (!provider && !model) {
      try {
        const old = JSON.parse(localStorage.getItem('creator_ai_cfg_v1'));
        if (typeof old?.baseUrl === 'string') baseUrl = old.baseUrl.trim().replace(/\/+$/, '');
        if (typeof old?.model === 'string') model = old.model;
      } catch (_) {}
    }
    return { provider, model, token, baseUrl };
  }

  function siteApiBase() {
    const ok = typeof location !== "undefined" && /^https?:$/.test(location.protocol);
    return ok ? location.origin + "/api" : "";
  }

  /* ---------- 本机存档 ---------- */
  function loadLocal() {
    try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || null; } catch (_) { return null; }
  }
  function saveLocal(s) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(s)); } catch (_) {}
  }

  /* ---------- 云端存档（Supabase） ---------- */
  function authHeaders() {
    const cfg = window.CLOUD_CONFIG || {};
    if (!cfg.url || !cfg.anonKey) return null;
    let sess = null;
    try { sess = JSON.parse(localStorage.getItem("cloud_session_v1")); } catch (_) {}
    if (!sess || !sess.access_token || !sess.user) return null;
    return {
      apikey: cfg.anonKey,
      Authorization: "Bearer " + sess.access_token,
      base: cfg.url,
      uid: sess.user.id
    };
  }

  async function cloudLoad() {
    const h = authHeaders();
    if (!h) return null;
    try {
      const r = await realFetch(h.base + "/rest/v1/game_saves?select=state&limit=1", {
        headers: { apikey: h.apikey, Authorization: h.Authorization }
      });
      if (!r.ok) return null;
      const rows = await r.json();
      return rows && rows[0] ? rows[0].state : null;
    } catch (_) { return null; }
  }

  async function cloudSave(s) {
    const h = authHeaders();
    if (!h) return;
    try {
      await realFetch(h.base + "/rest/v1/game_saves", {
        method: "POST",
        headers: {
          apikey: h.apikey,
          Authorization: h.Authorization,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({ user_id: h.uid, state: s, updated_at: new Date().toISOString() })
      });
    } catch (_) {}
  }

  function persist(s) {
    state = s;
    saveLocal(s);
    if (authHeaders()) cloudSave(s);
  }

  state = loadLocal();
  const ready = (async () => {
    const remote = await cloudLoad();
    if (remote) {
      try { state = E.validateSave(remote); saveLocal(state); } catch (_) {}
    }
  })();

  /* ---------- 工具 ---------- */
  function json(obj, code) {
    return new Response(JSON.stringify(obj), {
      status: code || 200,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }
  function err(msg, code) { return json({ error: msg }, code || 400); }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- 本站 AI 调用：唯一的叙事来源 ---------- */
  const STORY_SYSTEM = "你是中文互动文字冒险的叙述者，文风克制、有画面感。下面给出的【权威结算】已经由游戏规则算定，" +
    "你只能围绕它写景、写人、写对话与心理，绝不能改变点数、敌意、天数、线索数量、输赢，也不能新增道具或额外规则。" +
    "尊重用户设定的世界、战力与内容边界。只输出叙事正文，不要 JSON、标题或解释。";

  async function callChat(messages, onDelta, extra = {}) {
    const c = aiConfig();
    if (!c.token) throw new Error("请先用记忆宝账号登录，再开启 AI 叙事。");
    const config = Object.assign({ fast: true }, extra);
    if (c.baseUrl && c.baseUrl !== siteApiBase()) config.base_url = c.baseUrl;
    if (c.provider) config.provider = c.provider;
    if (c.model) config.model = c.model;
    const r = await aiFetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, config })
    });
    if (!r.ok) {
      let msg = "HTTP " + r.status;
      try { const t = await r.text(); const j = JSON.parse(t); if (j && j.error) msg = j.error; } catch (_) {}
      throw new Error(msg);
    }
    if (!r.body) throw new Error("AI 接口没有返回可读取的内容。");
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "", full = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        const v = line.trim();
        if (!v.startsWith("data:")) continue;
        const data = v.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch (_) { continue; }
        const t = ev && ev.choices && ev.choices[0] && ev.choices[0].delta && ev.choices[0].delta.content;
        if (typeof t === "string" && t) { full += t; if (onDelta) onDelta(t); }
      }
    }
    return full;
  }

  function worldBrief(s) {
    return s ? `世界：${s.world.expanded}\n难度：${s.difficulty}，第${s.day}天，点数${s.points}%，敌意${s.hostility}%，线索${s.clues}/3。` : "";
  }

  function storyMessages(kind, s, mechanical, input) {
    const recent = s ? JSON.stringify(s.history.slice(-6)) : "[]";
    let user = "";
    if (kind === "start") {
      user = `世界草案：\n${input.world || ""}\n战力体系：${input.power || ""}\n角色：${input.character || ""}\n目标：${input.goal || ""}\n边界：${input.boundaries || "无"}\n\n规则背景（只作舞台，不要照抄）：${mechanical}\n\n请写一段 200–400 字的开场，直接进入场景，不要复述设定清单。`;
    } else {
      user = `${worldBrief(s)}\n最近对话：${recent}\n用户行动：${input.text || ""}\n【权威结算】：${mechanical}\n\n请写 150–350 字叙事，把结算结果自然写进故事。`;
    }
    return [{ role: "system", content: STORY_SYSTEM }, { role: "user", content: user }];
  }

  function replaceLastAssistant(s, text) {
    for (let i = s.history.length - 1; i >= 0; i--) {
      if (s.history[i].role === "assistant") { s.history[i].text = text; return; }
    }
    E.addHistory(s, "assistant", text);
  }

  function streamState(finalState, messages) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(c) {
        const send = obj => c.enqueue(enc.encode("data: " + JSON.stringify(obj) + "\n\n"));
        let text = "";
        try {
          text = await callChat(messages, delta => send({ type: "text", text: delta }));
          if (!text.trim()) throw new Error("AI 没有返回正文。");
          replaceLastAssistant(finalState, text.trim());
          persist(finalState);
          send({ type: "state", state: finalState });
        } catch (e) {
          const msg = e.name === "TimeoutError" || e.name === "AbortError" ? "AI 请求超时" : (e.message || "未知错误");
          send({ type: "text", text: "\n\n[AI 叙事失败：" + msg + "。规则结算已保存，可以重试或继续游玩。]" });
          persist(finalState);
          send({ type: "state", state: finalState });
        } finally {
          try { c.close(); } catch (_) {}
        }
      }
    }), {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" }
    });
  }

  /* ---------- 世界观展开：AI 按叙事顺序梳理 ---------- */
  function prologueMessages(s) {
    return [
      { role: "system", content: "你是世界观导读作者。把用户给的世界设定整理成有叙事顺序的导读，先讲世界从何而来，再讲力量规则、主角处境与当前目标，最后留一个悬念。语言克制、有画面感，重点处用 **加粗** 标出。只输出导读正文。" },
      { role: "user", content: `世界名称：${s.world.name}\n基本世界：${s.world.world}\n战力体系：${s.world.power}\n角色：${s.world.character}\n目标：${s.world.goal}\n边界：${s.world.boundaries || "无"}\n\n请写 300–600 字导读，段落之间用空行分隔。` }
    ];
  }

  /* ---------- AI 自动优化：把残缺草案补全 ---------- */
  async function optimizeDraft(body) {
    const keys = ["name", "world", "power", "character", "goal", "boundaries"];
    const system = "你是世界观设定编辑。根据用户给出的片段补全一份文字冒险设定。只输出一个 JSON 对象，" +
      "必须包含 name / world / power / character / goal / boundaries 六个字符串字段，不要代码块、不要解释。";
    const user = "已填写的片段（空字符串表示未填）：\n" + keys.map(k => `${k}: ${String(body[k] || "").slice(0, 2000)}`).join("\n") +
      "\n\n要求：保留已填内容的核心意思，把空缺补全；未填的世界观与战力要有内在一致性，角色要有弱点和明确目标；边界写清不希望出现的内容。";
    const raw = await callChat([{ role: "system", content: system }, { role: "user", content: user }]);
    const cut = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    let obj = {};
    try { obj = JSON.parse(cut >= 0 && end > cut ? raw.slice(cut, end + 1) : raw); } catch (_) {
      throw new Error("AI 返回的设定格式无法解析，请稍后重试。");
    }
    const out = {};
    for (const k of keys) if (typeof obj[k] === "string") out[k] = obj[k].trim().slice(0, 8000);
    return out;
  }

  /* ---------- 拦截 fetch ---------- */
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!url.startsWith("/api/")) return realFetch(input, init);

    const path = url.split("?")[0];
    const method = ((init && init.method) || "GET").toUpperCase();

    if (path === "/api/chat" || path === "/api/check") return aiFetch(input, init);
    let body = {};
    try { body = init && init.body ? JSON.parse(init.body) : {}; } catch (_) { body = {}; }

    await ready;

    try {
      if (method === "GET" && path === "/api/state") return json({ state });

      if (path === "/api/config") {
        const c = aiConfig();
        if (method === "GET") {
          return json({
            configured: !!c.token,
            provider: c.provider,
            model: c.model,
            baseUrl: siteApiBase(),
            loggedIn: !!c.token
          });
        }
        // 与主站完全共用配置键：模型来源 + 按来源区分的模型名
        const provider = ["", "github"].includes(String(body.provider || "")) ? String(body.provider || "") : "";
        const model = String(body.model || "").trim().slice(0, 200);
        try {
          localStorage.setItem("ai_provider_pref", provider);
          localStorage.setItem(provider ? "ai_model_pref:" + provider : "ai_model_pref", model);
        } catch (_) {}
        return json({ configured: !!aiConfig().token, provider, model, baseUrl: siteApiBase(), loggedIn: !!aiConfig().token });
      }

      if (method === "POST" && path === "/api/optimize") {
        return json({ fields: await optimizeDraft(body) });
      }

      if (method === "POST" && path === "/api/prologue") {
        if (!state) return err("请先创建世界。");
        const enc = new TextEncoder();
        return new Response(new ReadableStream({
          async start(c) {
            const send = obj => c.enqueue(enc.encode("data: " + JSON.stringify(obj) + "\n\n"));
            try {
              await callChat(prologueMessages(state), delta => send({ type: "text", text: delta }));
            } catch (e) {
              send({ type: "text", text: "[世界观展开失败：" + (e.message || "未知错误") + "]" });
            } finally { try { c.close(); } catch (_) {} }
          }
        }), { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" } });
      }

      if (method === "GET" && (path === "/api/export" || path === "/api/world/export")) {
        if (!state) return err("尚未创建世界。");
        const payload = path === "/api/export"
          ? state
          : { version: 1, world: state.world, difficulty: state.difficulty };
        return new Response(JSON.stringify(payload, null, 2), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition": 'attachment; filename="' + (path === "/api/export" ? "creator-save" : "creator-world") + '.json"'
          }
        });
      }

      if (method === "POST" && path === "/api/start") {
        const result = E.start(body);
        // 规则文本只作为 AI 的舞台说明，不再展示给用户
        const messages = storyMessages("start", null, result.text, body);
        const text = await callChat(messages);
        if (!text.trim()) throw new Error("AI 没有返回开场正文。");
        replaceLastAssistant(result.state, text.trim());
        persist(result.state);
        return json({ state: result.state, text: text.trim() });
      }

      if (method === "POST" && path === "/api/import") {
        const next = E.validateSave(body.state || body);
        persist(next);
        return json({ state: next });
      }

      if (method === "POST" && (path === "/api/action" || path === "/api/confirm")) {
        if (!state) return err("请先创建世界。");
        const result = path === "/api/action" ? E.action(state, body) : E.confirm(state, body);
        if (result.state.status !== state.status || result.state.pending !== state.pending) persist(result.state);
        return streamState(result.state, storyMessages("action", result.state, result.text, body));
      }

      return err("接口不存在。", 404);
    } catch (e) {
      return json({ error: e && e.message ? e.message : "未知错误" }, 400);
    }
  };

  window.addEventListener("DOMContentLoaded", () => {
    const tip = document.createElement("div");
    tip.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:9999;font-size:12px;color:#8b8578;background:rgba(0,0,0,.35);padding:5px 10px;border-radius:999px;backdrop-filter:blur(6px)";
    tip.textContent = authHeaders() ? "☁ 存档已同步到账号" : "💾 存档在本机（登录后跨设备）";
    document.body.appendChild(tip);
  });
})();
