/* ============================================================
   每日签到 · yjy币
   - 首页 index.html：整屏签到现场（旧首页已搬到 home.html）
   - 记忆宝 /memory/：右下角浮动签到入口
   全部样式自带，不依赖前端框架的打包产物。
   ============================================================ */
(function () {
  "use strict";

  var TOKEN_KEY = "mb_token";
  var inMemory = /\/memory(\/|$|index\.html)/.test(location.pathname);
  var root = null;
  var state = { data: null, coin: "yjy币", painting: null };

  /* ---------------- 请求 ---------------- */
  function token() { return localStorage.getItem(TOKEN_KEY) || ""; }

  async function api(path, opts) {
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    if (token()) headers.Authorization = "Bearer " + token();
    var res = await fetch("/api/mb" + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    });
    var text = await res.text();
    var data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = {}; }
    if (!res.ok) {
      var error = new Error(data.error || "请求失败（" + res.status + "）");
      error.status = res.status;
      throw error;
    }
    return data;
  }

  /* ---------------- 小工具 ---------------- */
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function today() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  }
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function prng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------------- 印象派画布 ---------------- */
  function paintPainting(canvas, day) {
    var rand = prng(hash("impressionist:" + day));
    var w = canvas.width = 960;
    var h = canvas.height = 600;
    var ctx = canvas.getContext("2d");
    var palettes = [
      ["#f6c88a", "#e69a6a", "#8fb8a3", "#5b7f78", "#3d5c66", "#d9e4dc"],
      ["#f7d9a6", "#e8a87c", "#b6c8cf", "#7b9bb0", "#425f72", "#eef1e9"],
      ["#f2b880", "#d8876a", "#a4b78f", "#6d8c6a", "#3f5e61", "#f5e6c8"],
      ["#fbe0a5", "#efb36f", "#9bb7b5", "#5c8089", "#334e5c", "#e8d8bd"]
    ];
    var p = palettes[Math.floor(rand() * palettes.length)];

    // 天空 → 水面的大面积底色
    var sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, p[0]);
    sky.addColorStop(0.52, p[1]);
    sky.addColorStop(0.55, p[3]);
    sky.addColorStop(1, p[4]);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 太阳
    var sunX = w * (0.18 + rand() * 0.64);
    var sunY = h * (0.16 + rand() * 0.16);
    var glow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 150);
    glow.addColorStop(0, "rgba(255,248,214,.95)");
    glow.addColorStop(0.35, "rgba(255,220,160,.45)");
    glow.addColorStop(1, "rgba(255,220,160,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(sunX - 160, sunY - 160, 320, 320);

    // 短笔触：印象派的点彩
    function dab(x, y, length, width, angle, color, alpha) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, length, width, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    var i, x, y, color;
    for (i = 0; i < 1500; i++) {
      x = rand() * w;
      y = rand() * h * 0.55;
      color = p[Math.floor(rand() * p.length)];
      dab(x, y, 5 + rand() * 14, 1.5 + rand() * 3, (rand() - 0.5) * 0.9, color, 0.18 + rand() * 0.32);
    }
    // 水面倒影
    for (i = 0; i < 900; i++) {
      x = rand() * w;
      y = h * 0.55 + rand() * h * 0.45;
      color = rand() < 0.35 ? p[0] : p[Math.floor(rand() * p.length)];
      dab(x, y, 8 + rand() * 22, 1 + rand() * 2, (rand() - 0.5) * 0.12, color, 0.12 + rand() * 0.28);
    }
    // 岸边树影
    var treeX = w * (0.7 + rand() * 0.2);
    for (i = 0; i < 320; i++) {
      x = treeX + (rand() - 0.5) * w * 0.34;
      y = h * (0.34 + rand() * 0.26);
      dab(x, y, 4 + rand() * 11, 2 + rand() * 5, (rand() - 0.5) * 1.6,
        rand() < 0.5 ? p[3] : p[4], 0.2 + rand() * 0.4);
    }
    // 一层柔光
    ctx.fillStyle = "rgba(255,244,220,.06)";
    ctx.fillRect(0, 0, w, h);
  }

  /* ---------------- 礼花 ---------------- */
  function fireworks(canvas, done) {
    var ctx = canvas.getContext("2d");
    var w = canvas.width = Math.min(window.innerWidth, 1200) * (window.devicePixelRatio || 1);
    var h = canvas.height = Math.min(window.innerHeight, 900) * (window.devicePixelRatio || 1);
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    var colors = ["#d4a259", "#f4d9a0", "#e88b7d", "#8fb8c9", "#ffffff"];
    var particles = [];
    var n = 0;
    for (var burst = 0; burst < 3; burst++) {
      var cx = w * (0.25 + burst * 0.25);
      var cy = h * (0.32 + Math.random() * 0.18);
      for (var i = 0; i < 70; i++) {
        var a = (Math.PI * 2 * i) / 70 + Math.random() * 0.2;
        var speed = (1.6 + Math.random() * 3.2) * (window.devicePixelRatio || 1);
        particles.push({
          x: cx, y: cy,
          vx: Math.cos(a) * speed,
          vy: Math.sin(a) * speed,
          life: 1,
          color: colors[Math.floor(Math.random() * colors.length)]
        });
      }
    }
    var start = performance.now();
    function frame(now) {
      var elapsed = now - start;
      ctx.clearRect(0, 0, w, h);
      particles.forEach(function (p) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.035 * (window.devicePixelRatio || 1);
        p.life -= 0.012;
        if (p.life <= 0) return;
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.6 * (window.devicePixelRatio || 1), 0, Math.PI * 2);
        ctx.fill();
      });
      if (elapsed < 1500) requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, w, h); if (done) done(); }
    }
    requestAnimationFrame(frame);
  }

  /* ---------------- 提示 ---------------- */
  function toast(message, bad) {
    var box = root.querySelector(".yjy-toast");
    if (!box) {
      box = el("div", "yjy-toast");
      root.appendChild(box);
    }
    box.textContent = message;
    box.classList.toggle("bad", !!bad);
    box.classList.add("show");
    clearTimeout(box._timer);
    box._timer = setTimeout(function () { box.classList.remove("show"); }, 2600);
  }

  /* ---------------- 样式 ---------------- */
  function injectStyle() {
    var css = [
      "#yjy-root{position:fixed;inset:0;z-index:9999;color:#ecebe7;font-family:'KaiTi','楷体','STKaiti','Noto Serif SC',serif;background:#101116;overflow:auto}",
      "#yjy-root.yjy-floating{background:rgba(16,17,22,.97);backdrop-filter:blur(10px)}",
      "#yjy-root *{box-sizing:border-box}",
      "#yjy-root .yjy-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(18px) brightness(.32) saturate(1.15);transform:scale(1.08);opacity:0;transition:opacity 1.2s}",
      "#yjy-root.revealed .yjy-bg{opacity:1}",
      "#yjy-root .yjy-top{position:relative;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:18px 24px;flex-wrap:wrap}",
      "#yjy-root .yjy-brand{font-family:'SimHei',sans-serif;font-size:13px;letter-spacing:4px;color:#d4a259}",
      "#yjy-root .yjy-top-right{display:flex;align-items:center;gap:14px;font-size:13px}",
      "#yjy-root a{color:#cfcdc7;text-decoration:none;border-bottom:1px solid rgba(255,255,255,.25)}",
      "#yjy-root a:hover{color:#d4a259}",
      "#yjy-root .yjy-coin{color:#d4a259;font-size:15px;letter-spacing:1px}",
      "#yjy-root .yjy-close{background:none;border:1px solid rgba(255,255,255,.24);color:#ecebe7;border-radius:8px;padding:5px 12px;cursor:pointer;font:inherit;font-size:13px;display:none}",
      "#yjy-root.yjy-floating .yjy-close{display:inline-block}",
      "#yjy-root .yjy-main{position:relative;max-width:880px;margin:0 auto;padding:8px 26px 72px;text-align:center}",
      "#yjy-root h1{font-family:'SimHei','Noto Serif SC',sans-serif;font-weight:400;font-size:clamp(30px,5vw,46px);letter-spacing:8px;margin:26px 0 8px}",
      "#yjy-root .yjy-date{color:#a3a19a;font-size:13px;letter-spacing:3px;margin-bottom:34px}",
      "#yjy-root .yjy-btn{display:inline-block;background:#d4a259;color:#14100a;border:none;border-radius:999px;padding:13px 42px;font:inherit;font-size:17px;letter-spacing:4px;cursor:pointer;transition:transform .18s,box-shadow .18s;box-shadow:0 8px 30px rgba(212,162,89,.24)}",
      "#yjy-root .yjy-btn:hover{transform:translateY(-2px);box-shadow:0 12px 36px rgba(212,162,89,.36)}",
      "#yjy-root .yjy-btn:disabled{opacity:.55;cursor:default;transform:none}",
      "#yjy-root .yjy-btn.ghost{background:transparent;color:#d4a259;border:1px solid #d4a259;box-shadow:none}",
      "#yjy-root .yjy-result{margin:30px auto 0;min-height:96px;font-size:19px;line-height:2;color:#ecebe7;opacity:0;transform:translateY(10px);transition:opacity .7s,transform .7s}",
      "#yjy-root.revealed .yjy-result{opacity:1;transform:none}",
      "#yjy-root .yjy-result b{color:#d4a259;font-weight:400;font-size:23px}",
      "#yjy-root .yjy-art{position:relative;display:none;max-width:760px;margin:26px auto 0;border:1px solid rgba(255,255,255,.14);border-radius:14px;overflow:hidden;box-shadow:0 18px 50px rgba(0,0,0,.5)}",
      "#yjy-root.revealed .yjy-art{display:block;animation:yjy-in .9s ease both}",
      "#yjy-root .yjy-art canvas{display:block;width:100%;height:auto}",
      "#yjy-root .yjy-art figcaption{padding:9px 14px;background:rgba(0,0,0,.35);color:#cfcdc7;font-size:12px;letter-spacing:2px;text-align:left}",
      "@keyframes yjy-in{from{opacity:0;transform:translateY(22px) scale(.98)}to{opacity:1;transform:none}}",
      "#yjy-root .yjy-advanced{display:none;margin:44px auto 0;max-width:760px;text-align:left}",
      "#yjy-root.revealed .yjy-advanced{display:block;animation:yjy-in .9s .25s ease both}",
      "#yjy-root .yjy-advanced>h2{font-family:'SimHei',sans-serif;font-weight:400;font-size:15px;letter-spacing:6px;color:#d4a259;margin:0 0 20px;text-align:center}",
      "#yjy-root .yjy-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}",
      "@media(max-width:720px){#yjy-root .yjy-grid{grid-template-columns:1fr}}",
      "#yjy-root .yjy-card{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.13);border-radius:14px;padding:20px}",
      "#yjy-root .yjy-card h3{font-family:'SimHei',sans-serif;font-weight:400;font-size:15px;letter-spacing:3px;margin:0 0 10px}",
      "#yjy-root .yjy-card p{color:#a3a19a;font-size:14px;line-height:1.8;margin:0 0 14px}",
      "#yjy-root .yjy-seq{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}",
      "#yjy-root .yjy-seq span{min-width:44px;text-align:center;padding:6px 10px;border:1px solid rgba(212,162,89,.45);border-radius:8px;color:#d4a259;font-family:'SimHei',sans-serif;letter-spacing:2px}",
      "#yjy-root .yjy-input,#yjy-root .yjy-area{width:100%;background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.18);border-radius:8px;color:#ecebe7;font:inherit;font-size:15px;padding:10px 12px;outline:none}",
      "#yjy-root .yjy-input:focus,#yjy-root .yjy-area:focus{border-color:#d4a259}",
      "#yjy-root .yjy-area{min-height:118px;resize:vertical;line-height:1.8}",
      "#yjy-root .yjy-row{display:flex;align-items:center;gap:10px;margin-top:12px}",
      "#yjy-root .yjy-row .yjy-btn{padding:8px 20px;font-size:14px;letter-spacing:2px}",
      "#yjy-root .yjy-count{color:#a3a19a;font-size:12px;margin-left:auto}",
      "#yjy-root .yjy-toast{position:fixed;left:50%;bottom:32px;transform:translate(-50%,20px);background:#d4a259;color:#14100a;padding:10px 22px;border-radius:999px;font-size:14px;letter-spacing:1px;opacity:0;pointer-events:none;transition:.25s;z-index:20}",
      "#yjy-root .yjy-toast.bad{background:#e07b6a;color:#fff}",
      "#yjy-root .yjy-toast.show{opacity:1;transform:translate(-50%,0)}",
      "#yjy-fab{position:fixed;right:22px;bottom:22px;z-index:9998;background:#d4a259;color:#14100a;border:none;border-radius:999px;padding:12px 22px;font-family:'SimHei',sans-serif;font-size:14px;letter-spacing:3px;cursor:pointer;box-shadow:0 10px 30px rgba(0,0,0,.35)}"
    ];
    var style = document.createElement("style");
    style.id = "yjy-style";
    style.textContent = css.join("\n");
    document.head.appendChild(style);
  }

  /* ---------------- 界面 ---------------- */
  function build() {
    if (document.getElementById("yjy-root")) return root;
    injectStyle();
    root = el("div");
    root.id = "yjy-root";
    if (inMemory) root.classList.add("yjy-floating");
    root.innerHTML = [
      '<canvas class="yjy-bg"></canvas>',
      '<canvas class="yjy-fx" style="position:fixed;inset:0;pointer-events:none;z-index:5"></canvas>',
      '<div class="yjy-top"><span class="yjy-brand">椋羽 · 今日签到</span>',
      '<div class="yjy-top-right"><span class="yjy-coin">yjy币 × <b class="yjy-balance">0</b></span>',
      '<a href="/home.html">主页合集 →</a>',
      '<button class="yjy-close" type="button">×</button></div></div>',
      '<div class="yjy-main">',
      '<h1>今日签到</h1>',
      '<div class="yjy-date"></div>',
      '<button class="yjy-btn yjy-check" type="button">签 到</button>',
      '<div class="yjy-result"></div>',
      '<figure class="yjy-art"><canvas width="960" height="600"></canvas>',
      '<figcaption>今日印象 · 每日随机生成</figcaption></figure>',
      '<section class="yjy-advanced"><h2>高 级 签 到</h2><div class="yjy-grid">',
      '<div class="yjy-card"><h3>益智签到 · +2 yjy币</h3><p class="yjy-puzzle-title"></p>',
      '<div class="yjy-seq"></div><input class="yjy-input" type="number" inputmode="numeric" placeholder="下一项是多少？">',
      '<div class="yjy-row"><button class="yjy-btn ghost yjy-bonus" type="button">提交答案</button><span class="yjy-bonus-hint"></span></div></div>',
      '<div class="yjy-card"><h3>给 wq 提建议 · +5 yjy币</h3>',
      '<p>写满 50 个字，每周可以领一次奖励。认真的建议会被看到。</p>',
      '<textarea class="yjy-area" placeholder="今天想说点什么…"></textarea>',
      '<div class="yjy-row"><button class="yjy-btn ghost yjy-suggest" type="button">提交建议</button><span class="yjy-count">0 / 50</span></div></div>',
      '</div></section></div>'
    ].join("");
    document.body.appendChild(root);
    root.querySelector(".yjy-close").onclick = close;
    root.querySelector(".yjy-check").onclick = doCheckin;
    root.querySelector(".yjy-bonus").onclick = doBonus;
    root.querySelector(".yjy-suggest").onclick = doSuggestion;
    root.querySelector(".yjy-area").addEventListener("input", function () {
      root.querySelector(".yjy-count").textContent = this.value.trim().length + " / 50";
    });
    if (inMemory) {
      var fab = el("button", "", "签到");
      fab.id = "yjy-fab";
      fab.type = "button";
      fab.onclick = open;
      document.body.appendChild(fab);
      root.style.display = "none";
    }
    return root;
  }

  function render(data, resultText) {
    state.data = data;
    root.querySelector(".yjy-balance").textContent = data.balance;
    root.querySelector(".yjy-date").textContent = today().replace(/-/g, " · ") + " · " + (data.name || "");
    var checkBtn = root.querySelector(".yjy-check");
    var result = root.querySelector(".yjy-result");

    if (data.checkedToday) {
      root.classList.add("revealed");
      checkBtn.textContent = "今日已签到";
      checkBtn.disabled = true;
      result.innerHTML = "<b>" + (data.name || "你") + " 已签到！</b><br>今日奖励已到账 · 已连续签到 " +
        data.streak + " 天" + (resultText ? "<br>" + resultText : "");
      paintPainting(root.querySelector(".yjy-art canvas"), today());
    } else {
      checkBtn.textContent = "签 到";
      checkBtn.disabled = false;
      result.textContent = "";
    }

    var puzzleTitle = root.querySelector(".yjy-puzzle-title");
    var seqBox = root.querySelector(".yjy-seq");
    puzzleTitle.textContent = data.puzzle.title;
    seqBox.replaceChildren.apply(seqBox, data.puzzle.seq.map(function (n) { return el("span", "", String(n)); }));
    root.querySelector(".yjy-bonus-hint").textContent = data.bonusDone ? "今天已领 +2" : "";
    root.querySelector(".yjy-bonus").disabled = !!data.bonusDone || !data.checkedToday;

    var suggestBtn = root.querySelector(".yjy-suggest");
    suggestBtn.disabled = !data.canSuggest;
    suggestBtn.textContent = data.canSuggest ? "提交建议" : "本周已领奖";
  }

  function open() {
    build();
    root.style.display = "";
    load();
  }
  function close() { if (root) root.style.display = "none"; }

  /* ---------------- 动作 ---------------- */
  async function load() {
    try {
      var data = await api("/checkin");
      render(data);
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function doCheckin() {
    var btn = root.querySelector(".yjy-check");
    btn.disabled = true;
    btn.textContent = "签到中…";
    try {
      var data = await api("/checkin", { method: "POST", body: {} });
      fireworks(root.querySelector(".yjy-fx"), function () {
        var extra = data.reward ? "今日获得 <b>+" + data.reward + " yjy币</b>" : "";
        render(data, extra);
        toast("签到成功，获得 " + (data.reward || 0) + " yjy币");
      });
    } catch (error) {
      toast(error.message, true);
      btn.disabled = false;
      btn.textContent = "签 到";
    }
  }

  async function doBonus() {
    var input = root.querySelector(".yjy-input");
    var value = Number(input.value);
    if (!input.value.trim() || !Number.isFinite(value)) { toast("先填一个数字", true); return; }
    try {
      var data = await api("/checkin/bonus", { method: "POST", body: { answer: value } });
      render(data, "益智签到 +2 yjy币");
      input.value = "";
      toast("答对了，+2 yjy币");
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function doSuggestion() {
    var area = root.querySelector(".yjy-area");
    var text = area.value.trim();
    if (text.length < 50) { toast("还差 " + (50 - text.length) + " 个字", true); return; }
    try {
      var data = await api("/checkin/suggestion", { method: "POST", body: { text: text } });
      render(data, "建议已被收到，+5 yjy币");
      area.value = "";
      root.querySelector(".yjy-count").textContent = "0 / 50";
      toast("谢谢，+5 yjy币");
    } catch (error) {
      toast(error.message, true);
    }
  }

  function boot() {
    build();
    if (!inMemory) load();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
