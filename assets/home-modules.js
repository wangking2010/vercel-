/* ============ 首页个性化显示 ============
   用户可设置首页显示哪些模块：
   ①每日一句 ②考试倒计时 ③天气 ④自定义事件 ⑤AI对话笔记 ⑥日历 ⑦背诵内容
   （字体 / 背景图在 ⚙ 外观面板里设置，全站共用）
   设置保存在记忆宝账号的偏好里（换设备也跟随），本地缓存兜底。
   ============================================================ */
(function () {
  const KEY = "home_prefs_v1";
  const DEFAULTS = {
    modules: { quote: true, exam: true, weather: true, events: true, notes: true, calendar: true, recite: true },
    city: "杭州",
    events: [],   // [{date:"2026-01-01", name:"事件"}]
    recite: ""
  };

  let config = load();
  function load() {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(KEY)) || {}); }
    catch (_) { return Object.assign({}, DEFAULTS); }
  }
  function cache() {
    try { localStorage.setItem(KEY, JSON.stringify(config)); } catch (_) {}
  }

  const API = window.MB && MB.api ? MB.api : null;

  /* 模块卡片样式（只注入一次，不污染其他页面） */
  (function injectCss() {
    if (document.getElementById("home-modules-css")) return;
    const style = document.createElement("style");
    style.id = "home-modules-css";
    style.textContent =
      ".hm-card h2{font-family:var(--font-ui);font-size:17px;letter-spacing:2px;margin-bottom:12px}" +
      ".hm-body{min-height:20px}" +
      ".hm-row{display:flex;justify-content:space-between;gap:10px;color:var(--ink-soft);font-size:14.5px;padding:7px 0;border-bottom:1px dashed var(--line)}" +
      ".hm-row:last-child{border-bottom:none}" +
      ".hm-accent{color:var(--accent);font-family:var(--font-ui)}" +
      ".hm-more{color:var(--muted);font-size:12.5px;margin-top:8px}" +
      ".hm-city{color:var(--muted);font-size:13px;margin-bottom:8px}" +
      ".hm-loading{color:var(--muted);font-size:14px;line-height:2}" +
      ".cal-title{font-family:var(--font-ui);letter-spacing:2px;margin-bottom:10px;color:var(--ink)}" +
      ".cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center;font-size:13px}" +
      ".cal-head{color:var(--muted);font-size:12px;padding:4px 0}" +
      ".cal-day{padding:6px 0;border-radius:7px;color:var(--ink-soft)}" +
      ".cal-day.today{background:var(--accent);color:var(--accent-ink);font-weight:bold}" +
      ".cal-day.event{box-shadow:inset 0 0 0 1px var(--accent);color:var(--accent)}" +
      ".recite-text{white-space:pre-wrap;word-break:break-word;color:var(--ink-soft);line-height:2.1;transition:filter .5s}" +
      ".recite-text.blurred{filter:blur(7px);user-select:none}" +
      ".mini{padding:6px 14px;border-radius:8px;border:1px solid var(--line);background:var(--glass);color:var(--muted);cursor:pointer;font:inherit;font-size:13px}" +
      ".mini:hover{border-color:var(--accent);color:var(--accent)}";
    document.head.appendChild(style);
  })();

  async function pull() {
    if (!API) return;
    try {
      const remote = await API("/prefs?key=home");
      if (remote && typeof remote === "object" && Object.keys(remote).length) {
        config = Object.assign({}, DEFAULTS, remote);
        config.modules = Object.assign({}, DEFAULTS.modules, remote.modules || {});
        cache();
        render();
      }
    } catch (_) { /* 未登录或网络问题就用本地缓存 */ }
  }

  let saveTimer = null;
  function push() {
    cache();
    if (!API) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      API("/prefs", { method: "POST", json: { k: "home", v: config } }).catch(() => {});
    }, 600);
  }

  /* ================= 天气（open-meteo，免费无密钥） ================= */
  const WMO = {
    0: "晴", 1: "大致晴朗", 2: "局部多云", 3: "阴",
    45: "雾", 48: "雾凇", 51: "毛毛雨", 53: "毛毛雨", 55: "浓毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "强冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒",
    80: "阵雨", 81: "强阵雨", 82: "暴雨", 85: "小阵雪", 86: "大阵雪",
    95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "强雷阵雨伴冰雹"
  };
  let geoCache = null;
  async function geocode(city) {
    if (geoCache && geoCache.city === city) return geoCache;
    const r = await fetch("https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(city) + "&count=1&language=zh&format=json");
    const data = await r.json();
    if (!data.results || !data.results.length) throw new Error("找不到城市");
    geoCache = { city, lat: data.results[0].latitude, lon: data.results[0].longitude };
    return geoCache;
  }
  async function renderWeather(box) {
    box.innerHTML = '<div class="hm-loading">正在获取天气…</div>';
    try {
      const geo = await geocode(config.city || "杭州");
      const r = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + geo.lat + "&longitude=" + geo.lon +
        "&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai&forecast_days=3");
      const data = await r.json();
      const days = data.daily;
      const rows = [0, 1, 2].map(i => {
        const date = days.time[i];
        const text = WMO[days.weather_code[i]] || "—";
        return "<div class='hm-row'><span>" + (i === 0 ? "今天" : i === 1 ? "明天" : date.slice(5)) +
          "</span><span>" + text + "</span><span>" + Math.round(days.temperature_2m_min[i]) + "～" + Math.round(days.temperature_2m_max[i]) + "℃</span></div>";
      }).join("");
      box.innerHTML = "<div class='hm-city'>📍 " + config.city + "</div>" + rows;
    } catch (e) {
      box.innerHTML = "<div class='hm-loading'>天气获取失败：" + e.message + "</div>";
    }
  }

  /* ================= 自定义事件 ================= */
  function renderEvents(box) {
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const list = (config.events || [])
      .filter(e => e && e.date && e.name)
      .sort((a, b) => a.date.localeCompare(b.date));
    const upcoming = list.filter(e => e.date >= today).slice(0, 5);
    const past = list.length - upcoming.length;
    if (!list.length) {
      box.innerHTML = "<div class='hm-loading'>还没有自定义事件。点右上角「⚙ 首页」添加，比如生日、考试、纪念日。</div>";
      return;
    }
    box.innerHTML = upcoming.map(e => {
      const d = Math.round((Date.parse(e.date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
      const label = d === 0 ? "就是今天" : "还有 " + d + " 天";
      return "<div class='hm-row'><span>" + e.name + "</span><span>" + e.date.slice(5) + "</span><span class='hm-accent'>" + label + "</span></div>";
    }).join("") + (past > 0 ? "<div class='hm-more'>…另有 " + past + " 个已过期事件</div>" : "");
  }

  /* ================= 日历 ================= */
  function renderCalendar(box) {
    const now = new Date(Date.now() + 8 * 3600000);
    const y = now.getFullYear(), m = now.getMonth();
    const todayStr = now.toISOString().slice(0, 10);
    const first = new Date(Date.UTC(y, m, 1));
    const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    let offset = (first.getUTCDay() + 6) % 7; // 周一开头
    const names = (config.events || []).map(e => e.date);
    let html = "<div class='cal-title'>" + y + " 年 " + (m + 1) + " 月</div><div class='cal-grid'>";
    for (const d of ["一", "二", "三", "四", "五", "六", "日"]) html += "<span class='cal-head'>" + d + "</span>";
    for (let i = 0; i < offset; i++) html += "<span></span>";
    for (let d = 1; d <= days; d++) {
      const ds = y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      const cls = "cal-day" + (ds === todayStr ? " today" : "") + (names.includes(ds) ? " event" : "");
      html += "<span class='" + cls + "'>" + d + "</span>";
    }
    box.innerHTML = html + "</div>";
  }

  /* ================= 背诵内容 ================= */
  function renderRecite(box) {
    if (!config.recite) {
      box.innerHTML = "<div class='hm-loading'>还没有背诵内容。点右上角「⚙ 首页」粘贴课文、古诗文……</div>";
      return;
    }
    box.innerHTML = "<div class='recite-text' id='recite-text'></div><div style='margin-top:12px'><button class='mini' id='recite-hide'>🙈 遮住试试背</button></div>";
    box.querySelector("#recite-text").textContent = config.recite;
    const btn = box.querySelector("#recite-hide");
    btn.onclick = () => {
      const text = box.querySelector("#recite-text");
      const hidden = text.classList.toggle("blurred");
      btn.textContent = hidden ? "👁 显示原文" : "🙈 遮住试试背";
    };
  }

  /* ================= 组装页面 ================= */
  function makePanel(id, title) {
    const sec = document.createElement("section");
    sec.className = "panel hm-card";
    sec.id = id;
    sec.innerHTML = "<h2>" + title + "</h2><div class='hm-body'></div>";
    return sec;
  }

  function render() {
    const modules = config.modules || {};
    // 原生模块
    document.querySelector(".daily-grid").style.display = modules.quote || modules.exam ? "" : "none";
    const quoteCard = document.querySelector(".daily-card");
    if (quoteCard) quoteCard.style.display = modules.quote ? "" : "none";
    const examCard = document.querySelectorAll(".daily-card")[1];
    if (examCard) examCard.style.display = modules.exam ? "" : "none";
    const notes = document.getElementById("notes");
    if (notes) notes.style.display = modules.notes ? "" : "none";

    // 动态模块
    let grid = document.getElementById("home-grid");
    if (!grid) {
      grid = document.createElement("div");
      grid.className = "daily-grid";
      grid.id = "home-grid";
      document.querySelector(".daily-grid").after(grid);
      grid.innerHTML = "";
    }
    grid.innerHTML = "";
    const defs = [
      ["weather", "☁ 天气", renderWeather],
      ["events", "✦ 自定义事件", renderEvents],
      ["calendar", "▦ 日历", renderCalendar],
      ["recite", "✍ 背诵内容", renderRecite]
    ];
    for (const [key, title, fn] of defs) {
      if (!modules[key]) continue;
      const panel = makePanel("hm-" + key, title);
      grid.appendChild(panel);
      fn(panel.querySelector(".hm-body"));
    }
    grid.style.display = grid.children.length ? "" : "none";
  }

  /* ================= 设置面板 ================= */
  function openSettings() {
    let mask = document.getElementById("home-mask");
    if (!mask) {
      mask = document.createElement("div");
      mask.className = "modal";
      mask.id = "home-mask";
      mask.innerHTML =
        '<div class="box"><button class="close-x" id="home-close">×</button>' +
        '<h3>⚙ 首页显示选项</h3>' +
        '<div class="sub">勾选你想在首页看到的模块；设置保存在你的账号里，换设备登录也一样。</div>' +
        '<div id="home-toggles"></div>' +
        '<label style="display:block;color:var(--muted);font-size:13px;margin:14px 0 5px">天气城市</label>' +
        '<input id="home-city" style="width:100%;padding:8px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);font:inherit;font-size:14px">' +
        '<label style="display:block;color:var(--muted);font-size:13px;margin:14px 0 5px">背诵内容（课文、古诗文……）</label>' +
        '<textarea id="home-recite" style="width:100%;min-height:90px;padding:8px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);font:inherit;font-size:14px;line-height:1.8;resize:vertical"></textarea>' +
        '<label style="display:block;color:var(--muted);font-size:13px;margin:14px 0 5px">自定义事件</label>' +
        '<div id="event-list"></div>' +
        '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<input id="event-name" placeholder="事件名称" style="flex:2;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);font:inherit;font-size:14px">' +
        '<input id="event-date" type="date" style="flex:1.4;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);font:inherit;font-size:14px">' +
        '<button class="mini" id="event-add">＋ 添加</button></div>' +
        '<div class="row-btns" style="display:flex;gap:10px;margin-top:20px">' +
        '<button class="btn-primary" id="home-save" style="flex:1;padding:10px 0;border-radius:9px;border:none;cursor:pointer;font-family:var(--font-ui);letter-spacing:2px">保存</button></div>' +
        "</div></div>";
      document.body.appendChild(mask);
      mask.addEventListener("click", e => { if (e.target === mask) mask.classList.remove("show"); });
      document.getElementById("home-close").onclick = () => mask.classList.remove("show");
    }
    // 开关
    const toggles = document.getElementById("home-toggles");
    const NAMES = [["quote", "每日一句"], ["exam", "考试倒计时"], ["weather", "天气"], ["events", "自定义事件"], ["notes", "AI 对话笔记"], ["calendar", "日历"], ["recite", "背诵内容"]];
    toggles.innerHTML = "";
    NAMES.forEach(([key, label]) => {
      const id = "hm-tg-" + key;
      const line = document.createElement("label");
      line.style.cssText = "display:flex;align-items:center;gap:10px;color:var(--ink);font-size:14.5px;margin:6px 0;cursor:pointer";
      line.innerHTML = '<input type="checkbox" id="' + id + '" ' + (config.modules[key] ? "checked" : "") + '> ' + label;
      toggles.appendChild(line);
    });
    // 事件编辑
    const list = document.getElementById("event-list");
    function drawEvents() {
      list.innerHTML = "";
      (config.events || []).forEach((e, i) => {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:center;gap:10px;color:var(--ink-soft);font-size:13.5px;margin:4px 0";
        row.innerHTML = "<span style='flex:1'>" + e.name + "（" + e.date + "）</span>";
        const del = document.createElement("button");
        del.className = "mini";
        del.textContent = "删除";
        del.onclick = () => { config.events.splice(i, 1); drawEvents(); };
        row.appendChild(del);
        list.appendChild(row);
      });
      if (!(config.events || []).length) list.innerHTML = "<div style='color:var(--muted);font-size:13px'>还没有事件。</div>";
    }
    drawEvents();
    document.getElementById("event-add").onclick = () => {
      const name = document.getElementById("event-name").value.trim();
      const date = document.getElementById("event-date").value;
      if (!name || !date) return alert("事件名称和日期都要填。");
      config.events = config.events || [];
      config.events.push({ name, date });
      document.getElementById("event-name").value = "";
      drawEvents();
    };
    document.getElementById("home-city").value = config.city || "";
    document.getElementById("home-recite").value = config.recite || "";

    document.getElementById("home-save").onclick = () => {
      NAMES.forEach(([key]) => { config.modules[key] = document.getElementById("hm-tg-" + key).checked; });
      config.city = document.getElementById("home-city").value.trim() || "杭州";
      config.recite = document.getElementById("home-recite").value;
      push();
      render();
      mask.classList.remove("show");
    };
    mask.classList.add("show");
  }

  /* 注入「⚙ 首页」按钮到顶栏 */
  function injectButton() {
    const right = document.querySelector("nav .right");
    if (!right || document.getElementById("home-gear")) return;
    const btn = document.createElement("button");
    btn.className = "icon-btn";
    btn.id = "home-gear";
    btn.title = "首页显示选项";
    btn.textContent = "⚙ 首页";
    btn.onclick = openSettings;
    right.insertBefore(btn, right.firstChild);
  }

  function init() {
    injectButton();
    render();
    pull();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
