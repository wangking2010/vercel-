/* ============ 共享外观逻辑：明暗 / 字号 / 背景图（三个页面通用，偏好共用） ============ */
(function () {
  const KEY = "ui_prefs_v1";
  const root = document.documentElement;
  let ui = {};
  try { ui = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { ui = {}; }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(ui)); }
    catch (_) { alert("背景图太大，浏览器存不下（换小点的图或改用图片链接）"); }
  }

  /* 首次访问跟随系统深浅，之后记住用户手动选的那一档 */
  function systemTheme() {
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch (_) { return "light"; }
  }

  function apply() {
    root.dataset.theme = ui.theme || systemTheme();
    root.style.setProperty("--fs", (ui.font || 17) + "px");
    const bg = document.getElementById("bg");
    if (bg) bg.style.setProperty("--user-bg", ui.bg ? 'url("' + ui.bg + '")' : "none");

    // 顶栏的月亮/太阳按钮
    const themed = root.dataset.theme || systemTheme();
    document.querySelectorAll("[data-theme-toggle]").forEach(b => {
      b.textContent = (themed === "light") ? "☀️" : "🌙";
      b.title = "切换明暗";
    });
    // 面板里的状态
    const fs = document.getElementById("ui-font");
    if (fs) { fs.value = ui.font || 17; document.getElementById("ui-font-val").textContent = ui.font || 17; }
    const url = document.getElementById("ui-bg-url");
    if (url) url.value = ui.bg || "";
    document.querySelectorAll("[data-theme-pick]").forEach(b => {
      b.classList.toggle("on", (b.dataset.themePick === "light") === (themed === "light"));
    });
  }

  function setTheme(t) { ui.theme = t; apply(); save(); }
  function toggleTheme() { setTheme(root.dataset.theme === "light" ? "dark" : "light"); }

  /* ---------- 注入设置面板 ---------- */
  function injectPanel() {
    const html =
      '<div id="ui-mask">' +
        '<div id="ui-panel">' +
          '<button id="ui-close">×</button>' +
          '<h3>⚙ 外观</h3>' +
          '<label>明暗主题</label>' +
          '<div class="row-btns">' +
            '<button class="mini-btn" data-theme-pick="dark" type="button">🌙 深色</button>' +
            '<button class="mini-btn" data-theme-pick="light" type="button">☀️ 浅色</button>' +
          '</div>' +
          '<label>字号</label>' +
          '<div class="app-row">' +
            '<input type="range" id="ui-font" min="14" max="22" step="1">' +
            '<span class="val" id="ui-font-val">17</span>' +
          '</div>' +
          '<label>氛围特效（羽尘 / 光标 / 点击烟火）</label>' +
          '<div class="row-btns">' +
            '<button class="mini-btn" data-fx-pick="on" type="button">✦ 开启</button>' +
            '<button class="mini-btn" data-fx-pick="off" type="button">○ 关闭</button>' +
          '</div>' +
          '<label>背景图</label>' +
          '<input type="url" id="ui-bg-url" placeholder="粘贴图片链接（https://…）">' +
          '<div class="row-btns">' +
            '<button class="mini-btn" id="ui-bg-file-btn" type="button">📁 选本地图片</button>' +
            '<button class="mini-btn" id="ui-bg-clear" type="button">✕ 恢复默认背景</button>' +
            '<input type="file" id="ui-bg-file" accept="image/*" style="display:none">' +
          '</div>' +
          '<div class="tip">这些偏好全站共用（保存在本浏览器）。背景图会画在玻璃面板下面。本地图片建议不超过 3MB。</div>' +
        '</div>' +
      '</div>' +
      '<button id="ui-gear" title="外观设置">⚙</button>';

    const box = document.createElement("div");
    box.innerHTML = html;
    document.body.appendChild(box);

    const mask = document.getElementById("ui-mask");
    document.getElementById("ui-gear").onclick = () => mask.classList.add("show");
    document.getElementById("ui-close").onclick = () => mask.classList.remove("show");
    mask.addEventListener("click", e => { if (e.target === mask) mask.classList.remove("show"); });

    document.querySelectorAll("[data-theme-pick]").forEach(b => {
      b.onclick = () => setTheme(b.dataset.themePick);
    });

    // 氛围特效开关：偏好存 ui_prefs_v1.fx，与 fx.js 共享
    function syncFx() {
      var on = window.FX ? window.FX.get() : false;
      document.querySelectorAll("[data-fx-pick]").forEach(b => {
        b.classList.toggle("on", (b.dataset.fxPick === "on") === on);
      });
    }
    document.querySelectorAll("[data-fx-pick]").forEach(b => {
      b.onclick = () => { if (window.FX) window.FX.set(b.dataset.fxPick === "on"); syncFx(); };
    });
    syncFx();

    document.getElementById("ui-font").addEventListener("input", e => {
      ui.font = +e.target.value;
      root.style.setProperty("--fs", ui.font + "px");
      document.getElementById("ui-font-val").textContent = ui.font;
    });
    document.getElementById("ui-font").addEventListener("change", save);

    document.getElementById("ui-bg-url").addEventListener("change", e => {
      ui.bg = e.target.value.trim();
      apply(); save();
    });
    document.getElementById("ui-bg-clear").onclick = () => { ui.bg = ""; apply(); save(); };
    document.getElementById("ui-bg-file-btn").onclick = () => document.getElementById("ui-bg-file").click();
    document.getElementById("ui-bg-file").addEventListener("change", e => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 3 * 1024 * 1024) alert("图片超过 3MB，浏览器可能存不下，建议压缩或用图片链接");
      const r = new FileReader();
      r.onload = () => { ui.bg = r.result; apply(); save(); };
      r.readAsDataURL(f);
    });
  }

  /* ---------- 顶栏主题按钮绑定 ---------- */
  function bindToggles() {
    document.querySelectorAll("[data-theme-toggle]").forEach(b => { b.onclick = toggleTheme; });
  }

  function init() {
    if (!document.getElementById("bg")) {
      const bg = document.createElement("div");
      bg.id = "bg";
      document.body.insertBefore(bg, document.body.firstChild);
    }
    injectPanel();
    bindToggles();
    apply();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.UI = { get: () => ui, apply, setTheme, toggleTheme, save };
})();
