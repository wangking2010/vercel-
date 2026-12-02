/* =====================================================================
   椋羽 · fx.js —— 羽尘 / 光标 / 点击烟火
   ---------------------------------------------------------------------
   设计纪律：
   1. 一个文件，各页面只加一行 <script src="assets/fx.js" defer>。
   2. 偏好存 ui_prefs_v1.fx：false 时全部关闭（外观设置面板里有开关）。
   3. prefers-reduced-motion 下不启动任何动画。
   4. 烟火只在「空白处」触发：a/button/input/textarea/select/label/
      [role=button]/.modal 上一律不响——这是原始需求。
   5. 只动 transform / opacity / filter，不碰布局属性。
   ===================================================================== */
(function () {
  "use strict";

  var KEY = "ui_prefs_v1";
  var prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { prefs = {}; }

  var reduce = false;
  try { reduce = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (_) {}
  }

  // fx 开关：缺省为开（除非系统要求减少动画）
  var on = prefs.fx !== false && !reduce;

  /* ---------- 第三团中景光（给 theme.css 的 .glow-c 提供元素） ----------
     #bg 由 theme.js 在 DOMContentLoaded 时注入，而 defer 的 fx.js 执行更早，
     所以这里等 DOM 就绪再挂，避免拿到 null。 */
  function addGlow() {
    var bg = document.getElementById("bg");
    if (bg && !bg.querySelector(".glow-c")) {
      var glow = document.createElement("span");
      glow.className = "glow-c";
      bg.appendChild(glow);
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addGlow);
  } else {
    addGlow();
  }

  /* ---------- 画布：星沙 + 烟火共用 ---------- */
  var canvas = document.createElement("canvas");
  canvas.id = "fx-sand";
  canvas.style.cssText = "position:fixed;inset:0;z-index:-1;pointer-events:none";
  document.body.appendChild(canvas);

  var ctx = canvas.getContext("2d");
  var W = 0, H = 0, DPR = Math.min(window.devicePixelRatio || 1, 2);
  function resize() {
    W = innerWidth; H = innerHeight;
    canvas.width = W * DPR; canvas.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  resize();
  addEventListener("resize", resize);

  function isDark() {
    return document.documentElement.dataset.theme === "dark";
  }
  var COLORS = ["63,86,208", "109,75,214", "255,255,255"];
  var mouse = { x: -999, y: -999 };

  /* ---------- 星沙 ---------- */
  var sand = [];
  function newSand(init) {
    return {
      x: Math.random() * W,
      y: init ? Math.random() * H : H + 10,
      r: .4 + Math.random() * 1.2,
      c: COLORS[(Math.random() * COLORS.length) | 0],
      vy: 6 + Math.random() * 8,
      ph: Math.random() * Math.PI * 2,
      wob: Math.random() * Math.PI * 2,
      amp: 8 + Math.random() * 14,
      star: Math.random() < .06
    };
  }
  function seedSand() {
    var n = Math.round(Math.min(140, Math.max(80, W / 14)));
    sand = [];
    for (var i = 0; i < n; i++) sand.push(newSand(true));
  }
  seedSand();

  /* ---------- 点击烟火 ---------- */
  var sparks = [];
  function burst(x, y) {
    var n = 12 + (Math.random() * 7 | 0);
    for (var i = 0; i < n; i++) {
      var a = -Math.PI / 2 + (Math.random() - .5) * 1.6, v = 2.2 + Math.random() * 2.8;
      sparks.push({
        x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        life: 600 + Math.random() * 300, t: 0, r: 1 + Math.random() * 1.6,
        c: COLORS[(Math.random() * COLORS.length) | 0]
      });
    }
  }

  addEventListener("pointermove", function (e) {
    mouse.x = e.clientX; mouse.y = e.clientY;
    // 卡片 tilt：把指针在卡片内的相对位置写成 CSS 变量
    var card = e.target.closest ? e.target.closest(".gcard") : null;
    if (card) {
      var r = card.getBoundingClientRect();
      card.style.setProperty("--mx", ((e.clientX - r.left) / r.width).toFixed(3));
      card.style.setProperty("--my", ((e.clientY - r.top) / r.height).toFixed(3));
    }
  }, { passive: true });

  document.addEventListener("click", function (e) {
    if (!on) return;
    // 功能键 / 输入控件 / 弹窗上一律不触发
    if (e.target.closest && e.target.closest(
      "a,button,input,textarea,select,label,[role=button],.modal,#ui-panel,#ui-gear"
    )) return;
    burst(e.clientX, e.clientY);
  });

  /* ---------- 主循环 ---------- */
  var last = 0, raf = null;
  function frame(now) {
    var dt = Math.min(50, now - last); last = now;
    var t = now / 1000, i, p;
    ctx.clearRect(0, 0, W, H);

    for (i = 0; i < sand.length; i++) {
      p = sand[i];
      p.y -= p.vy * dt / 1000;
      p.wob += dt / 1000 * .6;
      // 60px 内被鼠标轻轻拂开，再阻尼回位
      var dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
      if (d2 < 3600) {
        var d = Math.sqrt(d2) || 1, f = (60 - d) / 60;
        p.x += dx / d * f * 1.4; p.y += dy / d * f * 1.4;
      }
      if (p.y < -10) sand[i] = p = newSand(false);
      var alpha = .12 + .58 * (.5 + .5 * Math.sin(t * 1.4 + p.ph));
      var px = p.x + Math.sin(p.wob) * p.amp * .4;
      ctx.beginPath();
      ctx.arc(px, p.y, p.r, 0, 7);
      ctx.fillStyle = "rgba(" + p.c + "," + alpha.toFixed(3) + ")";
      ctx.fill();
      if (p.star && alpha > .5) { // 少数大颗粒：十字微光
        ctx.strokeStyle = "rgba(" + p.c + "," + (alpha * .25).toFixed(3) + ")";
        ctx.lineWidth = .6;
        var L = p.r * 5;
        ctx.beginPath();
        ctx.moveTo(px - L, p.y); ctx.lineTo(px + L, p.y);
        ctx.moveTo(px, p.y - L); ctx.lineTo(px, p.y + L);
        ctx.stroke();
      }
    }

    var light = !isDark();
    ctx.globalCompositeOperation = light ? "source-over" : "lighter";
    for (i = sparks.length - 1; i >= 0; i--) {
      p = sparks[i]; p.t += dt;
      if (p.t >= p.life) { sparks.splice(i, 1); continue; }
      p.vy += .12 * dt / 16; p.vx *= .985; p.vy *= .985;
      p.x += p.vx * dt / 16; p.y += p.vy * dt / 16;
      var k = 1 - p.t / p.life;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * k + .4, 0, 7);
      ctx.fillStyle = light
        ? "rgba(" + p.c + "," + (k * .8).toFixed(3) + ")"
        : "rgba(" + p.c + "," + (k * .95).toFixed(3) + ")";
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";

    raf = on ? requestAnimationFrame(frame) : null;
  }
  function start() {
    if (!raf && on) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }
  function stop() {
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    ctx.clearRect(0, 0, W, H);
    sparks.length = 0;
  }
  start();

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop(); else start();
  });

  /* ---------- 自定义光标：环追点，迟滞感 ---------- */
  var dot = null, ring = null;
  if (matchMedia("(pointer:fine)").matches && !reduce) {
    dot = document.createElement("div");
    ring = document.createElement("div");
    dot.id = "fx-cursor-dot"; ring.id = "fx-cursor-ring";
    dot.style.cssText = "position:fixed;z-index:999;width:6px;height:6px;border-radius:50%;" +
      "background:var(--accent);pointer-events:none;transform:translate(-50%,-50%);" +
      "transition:width .15s,height .15s,opacity .2s";
    ring.style.cssText = "position:fixed;z-index:999;width:26px;height:26px;border-radius:50%;" +
      "border:1.4px solid var(--accent);opacity:.75;pointer-events:none;" +
      "transform:translate(-50%,-50%);box-shadow:inset 0 0 6px rgba(255,255,255,.25);" +
      "transition:width .18s,height .18s,border-color .18s,opacity .2s";
    if (on) { document.body.appendChild(dot); document.body.appendChild(ring); }

    var rx = innerWidth / 2, ry = innerHeight / 2;
    (function loop() {
      rx += (mouse.x - rx) * .14; ry += (mouse.y - ry) * .14;
      if (dot && dot.parentNode) {
        dot.style.left = mouse.x + "px"; dot.style.top = mouse.y + "px";
        ring.style.left = rx + "px"; ring.style.top = ry + "px";
      }
      requestAnimationFrame(loop);
    })();

    document.addEventListener("pointerover", function (e) {
      if (!dot || !dot.parentNode) return;
      var hit = e.target.closest && e.target.closest("a,button,[role=button]");
      var typing = e.target.closest && e.target.closest("input,textarea,select");
      ring.style.width = hit ? "42px" : "26px";
      ring.style.height = hit ? "42px" : "26px";
      dot.style.width = hit ? "3px" : "6px";
      dot.style.height = hit ? "3px" : "6px";
      dot.style.opacity = typing ? "0" : "1";
      ring.style.opacity = typing ? "0" : ".75";
    });
  }

  /* ---------- 对外：供外观面板读取 / 切换 ---------- */
  window.FX = {
    get: function () { return on; },
    set: function (v) {
      on = !!v && !reduce; prefs.fx = on; save();
      if (on) {
        start();
        if (dot && !dot.parentNode) { document.body.appendChild(dot); document.body.appendChild(ring); }
      } else {
        stop();
        if (dot && dot.parentNode) { dot.remove(); ring.remove(); }
      }
      // 外观面板里的开关状态同步
      document.querySelectorAll("[data-fx-pick]").forEach(function (b) {
        b.classList.toggle("on", (b.dataset.fxPick === "on") === on);
      });
    },
    toggle: function () { window.FX.set(!on); },
    burst: burst
  };
})();
