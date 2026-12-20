/* ============================================================
   看板娘（Live2D）站点公共脚本
   ------------------------------------------------------------
   用法：在页面 </body> 前加一行即可（建议 defer）：
     <script src="/assets/live2d-girl.js" defer></script>

   - 形象层：本地 l2d-widget（assets/vendor/l2d-widget），加载失败自动回退 unpkg
   - 聊天层：直接复用本站 /api/chat（流式 SSE，需记忆宝登录态，密钥在服务端）
   - 只注入自己需要的 DOM 与样式，不污染页面其它脚本
   ============================================================ */
(function () {
  "use strict";
  if (window.KanbanGirl) return;   // 防重复注入

  /* ---------------- 角色表（只收 Cubism 2 模型 *.model.json） ----------------
     说明：本站的 l2d-widget 构建在 Cubism 4（*.model3.json）模型上会抛
     "is not a function"，实测无法渲染；Cubism 2 模型稳定可用。
     因此角色表统一改用 Cubism 2 资源，避免再出现「看板娘空白」。 */
  var CHARACTERS = [
    { emoji: "💧", name: "雫", desc: "经典老牌，表情最丰富",
      voice: "活泼爱撒娇的少女，语气轻快，喜欢用语气词",
      path: "https://model.hacxy.cn/shizuku/shizuku.model.json",
      tips: { welcomeMessage: ["诶嘿嘿，被发现啦～"],
              messages: ["要一起玩吗？", "今天天气怎么样？", "无聊的话就跟我说话吧"] } },
    { emoji: "🗡️", name: "HK416", desc: "少女前线，动作最多",
      voice: "冷静干脆的战术人形，说话简短带军事味，外冷内热",
      path: "https://model.hacxy.cn/HK416-1-normal/model.json",
      tips: { welcomeMessage: ["武器保养完毕，随时待命"],
              messages: ["别乱碰我的枪", "今天也要元气满满", "有事就叫我"] } },
    { emoji: "💙", name: "蕾姆", desc: "蓝发女仆，带语音",
      voice: "忠诚温柔的女仆，自称「蕾姆」，称对方为「主人」，说话礼貌又认真",
      path: "https://model.hacxy.cn/rem/model.json",
      tips: { welcomeMessage: ["蕾姆在这里哦，主人～"],
              messages: ["蕾姆最喜欢主人了", "今天想吃什么？", "休息一下吧"] } },
    { emoji: "🍩", name: "小埋", desc: "干物妹，宅力满格",
      voice: "懒散的宅女，叫对方「哥哥」，满脑子薯片可乐游戏，说话随便又可爱",
      path: "https://model.hacxy.cn/umaru/model.json",
      tips: { welcomeMessage: ["哥哥～给我买薯片！"],
              messages: ["游戏打到一半别烦我", "可乐配薯片，人间值得", "学习？明天再说吧"] } },
    { emoji: "☕", name: "智乃", desc: "点兔，兔子咖啡店",
      voice: "安静害羞的咖啡店少女，说话小声、简短，礼貌",
      path: "https://model.hacxy.cn/chino/model.json",
      tips: { welcomeMessage: ["欢迎光临 Rabbit House"],
              messages: ["要来杯咖啡吗？", "提比是最可爱的", "今天也请多关照"] } },
    { emoji: "🌸", name: "丛云", desc: "舰娘风格，和服",
      voice: "傲娇的和风舰娘，嘴上不承认但很关心人",
      path: "https://model.hacxy.cn/murakumo/model.json",
      tips: { welcomeMessage: ["哼，才不是特意来见你的"],
              messages: ["别盯着人家看啦", "茶泡好了，要喝吗", "真是拿你没办法"] } },
    { emoji: "🐉", name: "小林", desc: "龙女仆，带表情组",
      voice: "疲惫的上班族，吐槽风，说话直白，偶尔求安慰",
      path: "https://model.hacxy.cn/kobayaxi/model.json",
      tips: { welcomeMessage: ["上班好累…来杯啤酒"],
              messages: ["周末就想躺着", "代码写完了才能玩", "加班是不可能的"] } },
    { emoji: "🌻", name: "小春", desc: "元气少女",
      voice: "超级元气的少女，语气高昂，爱用感叹号",
      path: "https://model.hacxy.cn/koharu/model.json",
      tips: { welcomeMessage: ["今天也是超级好心情！"],
              messages: ["要不要一起出去玩", "最喜欢晴天了", "加油加油！"] } },
    { emoji: "🌙", name: "舞", desc: "安静系少女",
      voice: "安静寡言的少女，句子很短，偶尔说出很温柔的话",
      path: "https://model.hacxy.cn/mai/model.json",
      tips: { welcomeMessage: ["……晚上好"],
              messages: ["月亮很漂亮哦", "安静一点比较舒服", "……嗯"] } },
    { emoji: "⚓", name: "响", desc: "舰娘，白发红眼",
      voice: "冷静寡言的舰娘，说话简短，偶尔露出关心",
      path: "https://model.hacxy.cn/hibiki/hibiki.model.json",
      tips: { welcomeMessage: ["……在。"],
              messages: ["任务完成了吗", "别逞强", "陪你一会儿"] } },
    { emoji: "🎯", name: "Kar98k", desc: "少女前线，狙击手",
      voice: "优雅沉稳的狙击手，说话从容，带点老派礼数",
      path: "https://model.hacxy.cn/Kar98k-normal/model.json",
      tips: { welcomeMessage: ["瞄准完成，随时听候调遣"],
              messages: ["耐心是狙击手的素养", "需要我盯着谁？", "别站太靠前"] } },
    { emoji: "💫", name: "提亚", desc: "银发少女，安静",
      voice: "柔和安静的少女，语气清淡，喜欢陪伴",
      path: "https://model.hacxy.cn/tia/model.json",
      tips: { welcomeMessage: ["你好，我在这儿"],
              messages: ["今天也辛苦了", "陪我坐一会儿吧", "风吹着很舒服"] } },
    { emoji: "🍰", name: "泰蕾莎", desc: "温柔姐姐系",
      voice: "温柔成熟的姐姐，说话慢，爱照顾人",
      path: "https://model.hacxy.cn/terisa/model.json",
      tips: { welcomeMessage: ["来啦？先坐下歇歇"],
              messages: ["吃过饭了吗", "别熬太晚", "有事慢慢说"] } }
  ];

  var SIZE = 420;
  var POSITION = "bottom-left";
  var STORE_CHAR = "kg_char";
  var STORE_CHAT = "kg_chat_on";

  /* ---------------- 小工具 ---------------- */
  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
    } catch (e) { /* 隐私模式/被禁用：忽略即可，不影响主流程 */ }
    return null;
  }

  function typingFor(c) {
    return {
      param: c.path.indexOf(".model3.json") !== -1 ? "ParamMouthOpenY" : "PARAM_MOUTH_OPEN_Y",
      speed: 180
    };
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error("加载失败: " + src)); };
      document.head.appendChild(s);
    });
  }

  /* ---------------- 样式（跟随站点主题变量） ---------------- */
  var CSS = [
    "#kg-btn{position:fixed;left:22px;bottom:448px;width:46px;height:46px;border-radius:50%;border:none;cursor:pointer;z-index:9998;font-size:20px;line-height:1;display:flex;align-items:center;justify-content:center;background:var(--glass-strong,rgba(255,255,255,.95));color:var(--ink,#2c2a25);box-shadow:var(--shadow,0 6px 20px rgba(30,40,60,.18));transition:transform .15s}",
    `#kg-dismiss{display:none}
    .kg-compact #kg-controls,.kg-compact #kg-btn,.kg-compact #kg-menu,
    .kg-compact:not(.kg-open) #kg-chat,.kg-compact:not(.kg-open) .kg-widget{display:none!important}
    .kg-compact .kg-widget{pointer-events:none!important;left:4px!important;bottom:min(51dvh,350px)!important;transform-origin:left bottom!important;scale:.22!important}
    .kg-compact .kg-widget *{pointer-events:none!important}
    .kg-compact #kg-chat{box-sizing:border-box;right:8px;bottom:max(8px,env(safe-area-inset-bottom));width:min(340px,calc(100vw - 16px));max-height:46vh;max-height:min(46dvh,320px)}
    .kg-compact #kg-dismiss{display:block;min-height:36px;padding:0 10px;color:inherit;border:1px solid currentColor;border-radius:12px;background:none}
    .kg-compact #kg-input{min-width:0;font-size:16px}.kg-compact #kg-body{min-height:0;padding:5px 10px}
    .kg-compact #kg-head{padding:5px 10px;flex-shrink:0}
    @media(max-height:520px){.kg-compact .kg-widget,.kg-compact #kg-foot{display:none!important}.kg-compact #kg-chat{max-height:80vh;max-height:80dvh}}`,
    "#kg-btn:hover{transform:scale(1.08)}",
    "#kg-controls{position:fixed;z-index:10000;display:flex;align-items:center;gap:4px;color:#f7f5ff}",
    "#kg-options{display:flex;gap:4px;padding:3px;border-radius:10px;background:rgba(24,23,36,.88)}#kg-options[hidden]{display:none}",
    "#kg-settings{background:rgba(24,23,36,.65)!important}",
    "#kg-controls button{min-width:28px;min-height:32px;padding:2px 6px;color:inherit;font:inherit;font-size:13px;background:transparent;border:0;border-radius:8px;cursor:pointer}",
    "#kg-controls button:hover{background:#ffffff26}#kg-controls #kg-move{touch-action:none;cursor:grab;user-select:none}#kg-controls #kg-move:active{cursor:grabbing}",
    "#kg-menu{position:fixed;left:22px;bottom:506px;width:250px;max-height:340px;overflow-y:auto;padding:8px;border-radius:16px;z-index:9998;display:none;background:var(--glass-strong,rgba(255,255,255,.97));border:1px solid var(--line,rgba(0,0,0,.12));box-shadow:var(--shadow,0 10px 36px rgba(30,40,60,.16));backdrop-filter:blur(10px)}",
    "#kg-menu.open{display:block;animation:kg-pop .18s ease-out}",
    "#kg-menu::-webkit-scrollbar{width:5px}#kg-menu::-webkit-scrollbar-thumb{background:var(--line,rgba(0,0,0,.2));border-radius:3px}",
    ".kg-item{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:12px;cursor:pointer;transition:background .12s}",
    ".kg-item:hover{background:var(--accent-soft,rgba(120,140,255,.10))}",
    ".kg-item.active{background:var(--accent-soft,rgba(120,140,255,.16))}",
    ".kg-av{width:38px;height:38px;border-radius:11px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;font-size:20px;background:var(--code-bg,rgba(0,0,0,.05))}",
    ".kg-name{font-size:13.5px;font-weight:700;color:var(--ink,#2c2a25);line-height:1.4}",
    ".kg-desc{font-size:11.5px;color:var(--muted,#83806f);line-height:1.4}",
    ".kg-check{margin-left:auto;color:var(--accent,#a3691c);font-size:14px;visibility:hidden}",
    ".kg-item.active .kg-check{visibility:visible}",
    "@keyframes kg-pop{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}",
    "#kg-chat{position:fixed;right:20px;bottom:20px;width:330px;display:flex;flex-direction:column;border-radius:16px;overflow:hidden;z-index:9999;background:var(--glass-strong,rgba(255,255,255,.94));border:1px solid var(--line,rgba(0,0,0,.12));box-shadow:var(--shadow,0 10px 36px rgba(30,40,60,.14));backdrop-filter:blur(10px)}",
    "#kg-head{display:flex;align-items:center;justify-content:space-between;padding:11px 14px;font-size:13.5px;color:var(--ink-soft,#4a473f);cursor:pointer;user-select:none;background:var(--accent-soft,rgba(120,140,255,.08))}",
    "#kg-head-left{display:flex;align-items:center;gap:8px}",
    "#kg-avatar{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:15px;background:var(--code-bg,rgba(0,0,0,.06))}",
    "#kg-toggle{font-size:12px;color:var(--muted,#83806f)}",
    "#kg-body{height:320px;overflow-y:auto;padding:14px 12px;display:flex;flex-direction:column;gap:9px;font-size:14px;line-height:1.65;scroll-behavior:smooth;color:var(--ink,#2c2a25)}",
    "#kg-body::-webkit-scrollbar{width:5px}#kg-body::-webkit-scrollbar-thumb{background:var(--line,rgba(0,0,0,.2));border-radius:3px}",
    ".kg-msg{max-width:85%;padding:8px 13px;border-radius:14px;word-break:break-word;white-space:pre-wrap;animation:kg-pop .22s ease-out}",
    ".kg-msg.user{align-self:flex-end;background:var(--accent,#a3691c);color:var(--accent-ink,#fff8ec);border-bottom-right-radius:4px}",
    ".kg-msg.bot{align-self:flex-start;background:var(--code-bg,rgba(0,0,0,.06));border-bottom-left-radius:4px}",
    ".kg-msg.sys{align-self:center;background:transparent;color:var(--muted,#83806f);font-size:12px;padding:2px;text-align:center}",
    ".kg-msg.err{align-self:flex-start;background:rgba(224,123,106,.14);color:var(--err,#b04a3a);font-size:12.5px}",
    ".kg-msg.typing span{display:inline-block;width:5px;height:5px;margin-right:4px;border-radius:50%;background:var(--muted,#8b8b8b);animation:kg-blink 1.2s infinite}",
    ".kg-msg.typing span:nth-child(2){animation-delay:.2s}.kg-msg.typing span:nth-child(3){animation-delay:.4s}",
    "@keyframes kg-blink{0%,60%,100%{opacity:.25}30%{opacity:1}}",
    "#kg-form{display:flex;border-top:1px solid var(--line,rgba(0,0,0,.1))}",
    "#kg-input{flex:1;border:none;outline:none;padding:13px 14px;font-size:14px;background:transparent;color:var(--ink,#2c2a25);font-family:inherit}",
    "#kg-send{border:none;cursor:pointer;padding:0 20px;font-size:14px;font-family:inherit;background:var(--accent,#a3691c);color:var(--accent-ink,#fff8ec);transition:opacity .15s}",
    "#kg-send:hover{opacity:.9}#kg-send:disabled{opacity:.45;cursor:wait}",
    "#kg-foot{padding:7px 13px;font-size:12.5px;color:var(--muted,#83806f);border-top:1px solid var(--line,rgba(0,0,0,.06))}",
    "@media(max-width:640px){#kg-chat{width:calc(100vw - 40px);right:20px}#kg-btn{bottom:auto;top:96px}}"
  ].join("");

  function injectCss() {
    if (document.getElementById("kg-style")) return;
    var st = document.createElement("style");
    st.id = "kg-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  /* ---------------- DOM ---------------- */
  function buildDom() {
    var btn = document.createElement("button");
    btn.id = "kg-btn";
    btn.title = "换角色";
    btn.textContent = "☺";

    var menu = document.createElement("div");
    menu.id = "kg-menu";

    var chat = document.createElement("div");
    chat.id = "kg-chat";
    chat.innerHTML =
      '<div id="kg-head"><div id="kg-head-left"><div id="kg-avatar">🦊</div>' +
      '<span id="kg-title">聊聊</span></div><span id="kg-toggle">收起 ▾</span></div>' +
      '<div id="kg-body"></div>' +
      '<form id="kg-form"><input id="kg-input" type="text" maxlength="300" placeholder="说点什么吧…" autocomplete="off">' +
      '<button id="kg-send" type="submit">发送</button></form>' +
      '<div id="kg-foot"><label title="使用微软神经网络语音，每个角色音色略有不同"><input type="checkbox" id="kg-voice"> 语音朗读</label></div>';

    document.body.appendChild(btn);
    document.body.appendChild(menu);
    document.body.appendChild(chat);
    const close = document.createElement('button');
    close.id = 'kg-dismiss';
    close.type = 'button';
    close.textContent = '关闭';
    close.onclick = () => showMobile(false);
    chat.querySelector('#kg-head').appendChild(close);
    return { btn: btn, menu: menu };
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    injectCss();

    var start = parseInt(store(STORE_CHAR) || "0", 10);
    if (!(start >= 0 && start < CHARACTERS.length)) start = 0;

    var dom = buildDom();
    var widget = null;

    // 先把已选角色轮换到第一位加载，避免"加载中切换"把组件卡死
    var ordered = CHARACTERS.slice(start).concat(CHARACTERS.slice(0, start));
    var previous = Array.from(document.body.children);
    widget = window.L2D_WIDGET.createWidget({
      size: SIZE,
      position: POSITION,
      model: ordered.map(function (c) {
        return {
          path: c.path,
          tips: Object.assign({ typing: typingFor(c), duration: 5000, interval: 12000 }, c.tips)
        };
      })
    });

    Object.assign(window.KanbanGirl, {
      widget: widget,
      characters: CHARACTERS,
      posOf: function (i) { return (i - start + CHARACTERS.length) % CHARACTERS.length; }
    });

    for (const el of document.body.children) {
      if (!previous.includes(el)) el.classList.add('kg-widget');
    }
    initPlacement(dom, Array.from(document.body.children).find(function (el) {
      return previous.indexOf(el) < 0 && el.firstElementChild && el.firstElementChild.tagName === "CANVAS";
    }));
    initChat(dom, widget, start);
    initPicker(dom, widget, start);
  }

  function initPlacement(dom, model) {
    if (!model) return;
    var key = "kg_placement_v1", saved;
    try { saved = JSON.parse(store(key)); } catch (_) {}
    var placement = Object.assign({ x: 0, bottom: 0, zoom: 1 }, saved);
    var scale, x, bottom, drag;
    var controls = document.createElement("div");
    controls.id = "kg-controls";
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "看板娘位置与大小");
    document.body.appendChild(controls);
    var options = document.createElement("div");
    options.id = "kg-options";
    options.hidden = true;
    var settings = document.createElement("button");
    settings.type = "button";
    settings.id = "kg-settings";
    settings.textContent = "⚙";
    settings.title = "看板娘设置";
    settings.setAttribute("aria-label", settings.title);
    settings.setAttribute("aria-controls", options.id);
    settings.setAttribute("aria-expanded", "false");
    controls.append(settings, options);
    function toggleSettings(open) {
      options.hidden = !open;
      settings.setAttribute("aria-expanded", String(open));
      if (!open) dom.menu.classList.remove("open");
      layout();
    }
    settings.addEventListener("click", function () { toggleSettings(options.hidden); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !options.hidden) {
        var restoreFocus = controls.contains(document.activeElement) || dom.menu.contains(document.activeElement);
        toggleSettings(false);
        if (restoreFocus) settings.focus();
      }
    });
    model.style.transformOrigin = "left bottom";
    Object.assign(dom.btn.style, { position: "static", width: "auto", height: "auto", fontSize: "16px", boxShadow: "none", background: "transparent" });
    dom.btn.type = "button";
    dom.btn.setAttribute("aria-label", "换角色");
    options.appendChild(dom.btn);
    function button(label, name, click) {
      var el = document.createElement("button");
      el.type = "button";
      el.textContent = label;
      el.title = name;
      el.setAttribute("aria-label", name);
      if (click) el.addEventListener("click", click);
      options.appendChild(el);
      return el;
    }
    var handle = button("移动", "拖动看板娘，或用方向键移动");
    handle.id = "kg-move";
    button("−", "缩小看板娘", function () { zoom(-0.15); });
    button("+", "放大看板娘", function () { zoom(0.15); });
    button("复位", "还原看板娘位置和大小", function () {
      placement = { x: 0, bottom: 0, zoom: 1 }; layout(); save();
    });

    function clamp(value, max) { return Math.min(Math.max(0, max), Math.max(0, value)); }
    function layout() {
      var vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      var controlHeight = 38, gap = 6, floor = 8;
      var reserved = controlHeight + gap + floor;
      var maxScale = Math.min(1.75, vw / model.offsetWidth, Math.max(1, vh - reserved) / model.offsetHeight);
      scale = Math.min(Math.max(0.35, placement.zoom), maxScale);
      var height = model.offsetHeight * scale;
      x = clamp(placement.x, vw - model.offsetWidth * scale);
      bottom = clamp(placement.bottom, vh - height - reserved);
      model.style.left = x + "px";
      model.style.bottom = bottom + reserved + "px";
      model.style.scale = String(scale);
      var controlX = clamp(x + 8, vw - controls.offsetWidth - 8);
      var controlBottom = bottom + floor;
      controls.style.left = controlX + "px";
      controls.style.bottom = controlBottom + "px";
      var above = vh - controlBottom - controlHeight - 14;
      dom.menu.style.left = clamp(controlX, vw - Math.min(250, vw - 16) - 8) + "px";
      dom.menu.style.width = "min(250px, calc(100vw - 16px))";
      dom.menu.style.zIndex = "10001";
      dom.menu.style.bottom = above >= 170 ? controlBottom + controlHeight + 6 + "px" : "auto";
      dom.menu.style.top = above >= 170 ? "auto" : vh - controlBottom + 6 + "px";
      dom.menu.style.maxHeight = Math.max(0, Math.min(340, above >= 170 ? above : controlBottom - 12)) + "px";
    }
    function save() { store(key, JSON.stringify(placement)); }
    function zoom(delta) {
      placement = { x: x, bottom: bottom, zoom: Math.max(0.35, Math.min(1.75, scale + delta)) };
      layout(); save();
    }
    function move(nextX, nextBottom) {
      placement.x = nextX; placement.bottom = nextBottom;
      layout(); placement.x = x; placement.bottom = bottom;
    }
    handle.addEventListener("pointerdown", function (e) {
      if (!e.isPrimary || e.button !== 0) return;
      drag = { id: e.pointerId, dx: x - e.clientX, dy: bottom + e.clientY };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointermove", function (e) {
      if (drag && drag.id === e.pointerId) move(e.clientX + drag.dx, drag.dy - e.clientY);
    });
    handle.addEventListener("lostpointercapture", function (e) {
      if (drag && drag.id === e.pointerId) { drag = null; save(); }
    });
    handle.addEventListener("keydown", function (e) {
      var step = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, 16], ArrowDown: [0, -16] }[e.key];
      if (!step) return;
      e.preventDefault(); move(x + step[0], bottom + step[1]); save();
    });
    window.addEventListener("resize", layout);
    layout();
  }

  /* ---------------- 角色选择 ---------------- */
  function initPicker(dom, widget, start) {
    var current = start;
    var switching = false;

    CHARACTERS.forEach(function (c, i) {
      var item = document.createElement("div");
      item.className = "kg-item" + (i === current ? " active" : "");
      item.innerHTML =
        '<div class="kg-av">' + c.emoji + "</div>" +
        '<div><div class="kg-name">' + c.name + "</div>" +
        '<div class="kg-desc">' + c.desc + "</div></div>" +
        '<div class="kg-check">✓</div>';
      item.addEventListener("click", function () {
        dom.menu.classList.remove("open");
        if (i === current || switching || !widget) return;
        switching = true;
        Promise.resolve(widget.switchModel(window.KanbanGirl.posOf(i)))
          .catch(function (e) { console.warn("[看板娘] 切换失败", e); })
          .then(function () { switching = false; });
        current = i;
        store(STORE_CHAR, String(i));
        Array.prototype.forEach.call(dom.menu.children, function (el) { el.classList.remove("active"); });
        item.classList.add("active");
        if (window.__kgSetChar) window.__kgSetChar(i);
        if (window.__kgSay) window.__kgSay("「" + c.name + "」来啦～");
      });
      dom.menu.appendChild(item);
    });

    dom.btn.addEventListener("click", function (e) {
      e.stopPropagation();
      dom.menu.classList.toggle("open");
    });
    document.addEventListener("click", function (e) {
      if (!dom.menu.contains(e.target) && e.target !== dom.btn) dom.menu.classList.remove("open");
    });
  }

  /* ---------------- 聊天（复用 /api/chat，流式） ---------------- */
  function initChat(dom, widget, start) {
    var body   = document.getElementById("kg-body");
    var form   = document.getElementById("kg-form");
    var input  = document.getElementById("kg-input");
    var send   = document.getElementById("kg-send");
    var title  = document.getElementById("kg-title");
    var avatar = document.getElementById("kg-avatar");
    var voice  = document.getElementById("kg-voice");
    var history = [];
    var current = start;

    function setChar(i) {
      if (audioEl || audioUrl) stopSpeech();
      current = i;
      avatar.textContent = CHARACTERS[i].emoji;
      title.textContent = "和" + CHARACTERS[i].name + "聊聊";
    }
    setChar(start);

    function addMsg(text, cls) {
      var d = document.createElement("div");
      d.className = "kg-msg " + cls;
      if (text) d.textContent = text;
      body.appendChild(d);
      body.scrollTop = body.scrollHeight;
      return d;
    }

    /* ---------------- 朗读：神经网络语音（服务端中转），失败才退回浏览器发音 ---------------- */

    var audioEl = null;
    var audioUrl = "";

    function stopSpeech() {
      if (audioEl) { try { audioEl.pause(); } catch (_) {} audioEl = null; }
      if (audioUrl) { try { URL.revokeObjectURL(audioUrl); } catch (_) {} audioUrl = ""; }
      if ("speechSynthesis" in window) { try { speechSynthesis.cancel(); } catch (_) {} }
    }

    /* 各角色音色微调，让她们听起来不是同一个人 */
    var VOICE_TABLE = {
      "仙狐小姐": { voice: "zh-CN-XiaoyiNeural", rate: "-2%", pitch: "+12%" },
      "雫": { voice: "zh-CN-XiaoxiaoNeural", rate: "+9%", pitch: "+10%" },
      "蕾姆": { voice: "zh-CN-XiaoxiaoNeural", rate: "-4%", pitch: "-8%" },
      "小埋": { voice: "zh-CN-XiaoyiNeural", rate: "+12%", pitch: "+18%" },
      "智乃": { voice: "zh-CN-XiaoyiNeural", rate: "-8%", pitch: "+16%" },
      "HK416": { voice: "zh-CN-XiaoxiaoNeural", rate: "+4%", pitch: "-12%" },
      "丛云": { voice: "zh-CN-XiaoxiaoNeural", rate: "+2%", pitch: "+2%" },
      "小春": { voice: "zh-CN-XiaoyiNeural", rate: "+10%", pitch: "+14%" },
      "舞": { voice: "zh-CN-XiaoyiNeural", rate: "-12%", pitch: "-4%" }
    };

    function voiceOf() {
      var v = VOICE_TABLE[CHARACTERS[current].name] || {};
      return {
        voice: v.voice || "zh-CN-XiaoxiaoNeural",
        rate: v.rate || "+2%",
        pitch: v.pitch || "+6%"
      };
    }

    function speakLocal(text) {
      if (!("speechSynthesis" in window)) return;
      try {
        var u = new SpeechSynthesisUtterance(text);
        u.lang = "zh-CN";
        u.rate = 1.05;
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      } catch (e) { /* 忽略 */ }
    }

    function requestTts(url, init) {
      return (window.SiteAI ? window.SiteAI.fetch(url, init) : fetch(url, init)).then(function (res) {
        if (!res.ok) {
          var e = new Error("tts " + res.status);
          e.status = res.status;
          throw e;
        }
        return res.blob();
      });
    }

    function speak(text) {
      if (!voice.checked || !text) return;
      stopSpeech();

      var v = voiceOf();
      var init = {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token() },
        body: JSON.stringify({ text: text, voice: v.voice, rate: v.rate, pitch: v.pitch })
      };

      // 主路径是重写出来的 /api/tts；万一那条改写没生效（404/405），直接打真实入口
      requestTts("/api/tts", init)
        .catch(function (err) {
          if (err && (err.status === 404 || err.status === 405)) return requestTts("/api/chat?tts=1", init);
          throw err;
        })
        .then(function (blob) {
          if (!blob || blob.size < 512) throw new Error("empty audio");
          audioUrl = URL.createObjectURL(blob);
          audioEl = new Audio(audioUrl);
          audioEl.onended = stopSpeech;
          var p = audioEl.play();
          if (p && p.catch) p.catch(function () { speakLocal(text); });
        })
        .catch(function () { speakLocal(text); });
    }

    function token() { return store("mb_token") || ""; }

    function persona() {
      var c = CHARACTERS[current];
      return "你是个人网站「椋羽」的看板娘，此刻扮演「" + c.name + "」。" +
        "性格与说话方式：" + c.voice + "。" +
        "规则：回复口语化、控制在 60 字以内，像即时聊天；不要用列表和标题；" +
        "不要自称 AI 或助手；涉及用户隐私不追问；遇到不懂的就俏皮地带过。";
    }

    // 折叠
    document.getElementById("kg-toggle").addEventListener("click", function () {
      var hidden = body.style.display === "none";
      body.style.display = hidden ? "flex" : "none";
      this.textContent = hidden ? "收起 ▾" : "展开 ▴";
    });

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || send.disabled) return;

      if (!token()) {
        addMsg("先用「记忆宝」登录才能跟我聊天哦 —— 点这里去登录：/memory", "sys");
        return;
      }

      input.value = "";
      addMsg(text, "user");
      history.push({ role: "user", content: text });

      send.disabled = true;
      var bubble = addMsg("", "bot typing");
      bubble.innerHTML = "<span></span><span></span><span></span>";

      try {
        var reqInit = {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [{ role: "system", content: persona() }].concat(history.slice(-8)),
            config: { fast: true }
          })
        };

        var res = window.SiteAI
          ? await window.SiteAI.fetch("/api/chat", reqInit)
          : await fetch("/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token() },
              body: reqInit.body
            });

        if (!res.ok) {
          var raw = await res.text().catch(function () { return ""; });
          var msg = "HTTP " + res.status;
          try { var j = JSON.parse(raw); if (j && j.error) msg = j.error; } catch (_) { if (raw) msg = raw.slice(0, 160); }
          throw new Error(msg);
        }
        if (!res.body) throw new Error("接口没有返回内容");

        bubble.className = "kg-msg bot";
        bubble.textContent = "";
        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = "";
        var answer = "";
        while (true) {
          var chunk = await reader.read();
          if (chunk.done) break;
          buf += dec.decode(chunk.value, { stream: true });
          var lines = buf.split("\n");
          buf = lines.pop();
          for (var k = 0; k < lines.length; k++) {
            var line = lines[k].trim();
            if (line.indexOf("data:") !== 0) continue;      // 跳过 ": ping" 心跳
            var data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            var ev;
            try { ev = JSON.parse(data); } catch (_) { continue; }
            var piece = ev && ev.choices && ev.choices[0] && ev.choices[0].delta && ev.choices[0].delta.content;
            if (typeof piece === "string" && piece) {
              answer += piece;
              bubble.textContent = answer;
              body.scrollTop = body.scrollHeight;
            }
          }
        }
        if (!answer) {
          bubble.className = "kg-msg err";
          bubble.textContent = "她好像走神了，再说一次试试？";
        } else {
          history.push({ role: "assistant", content: answer });
          speak(answer);
        }
      } catch (err) {
        bubble.className = "kg-msg err";
        var m = err && err.message ? err.message : "未知错误";
        if (/登录|token|401|403/i.test(m)) {
          bubble.textContent = "登录状态过期了，去 /memory 重新登录一下就能继续聊～";
        } else {
          bubble.textContent = "出错了：" + m;
        }
      } finally {
        send.disabled = false;
        input.focus();
      }
    });

    if (store(STORE_CHAT) === "0") voice.checked = false; else voice.checked = true;
    voice.addEventListener("change", function () { store(STORE_CHAT, this.checked ? "1" : "0"); });

    // 供角色切换时调用
    window.__kgSetChar = setChar;
    window.__kgSay = function (t) { addMsg(t, "sys"); };
  }

  /* ---------------- 入口：等组件脚本就绪 ---------------- */
  window.KanbanGirl = { ready: false };

  /* Cubism 4 模型（*.model3.json）必须先有 Cubism Core，否则核心库读不到模型只会静默失败。
     以前只加载了 widget，没加载 core，于是默认角色（Senko 等 model3）全是空白。 */
  function loadCore() {
    if (window.Live2DCubismCore) return Promise.resolve();
    return loadScript("/assets/vendor/l2d-widget/live2dcubismcore.min.js")
      .catch(function () {
        return loadScript("https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js");
      })
      .catch(function (e) {
        // Core 缺失只影响 Cubism4 模型，Cubism2（model.json）仍可显示，所以不中断启动
        console.warn("[看板娘] Cubism Core 未加载，将只显示 Cubism2 模型", e);
      });
  }

  function start() {
    if (window.L2D_WIDGET) return boot();

    loadCore()
      .then(function () {
        return loadScript("/assets/vendor/l2d-widget/index.min.js");
      })
      .then(function () {
        if (!window.L2D_WIDGET) throw new Error("组件未挂载");
        boot();
      })
      .catch(function () {
        // 本地文件缺失时回退 CDN
        return loadScript("https://unpkg.com/l2d-widget/dist/index.min.js").then(function () {
          if (window.L2D_WIDGET) boot();
        });
      })
      .catch(function (e) {
        console.error("[看板娘] 初始化失败：", e);
      });
  }

  function schedule() {
    const net = navigator.connection;
    if (net?.saveData || /2g/.test(net?.effectiveType || '')) {
      window.addEventListener('pointerdown', start, { once: true, passive: true });
      return;
    }
    if (window.requestIdleCallback) window.requestIdleCallback(start, { timeout: 2500 });
    else setTimeout(start, 600);
  }
  // Keep the login page free of overlays. On phones the only entry is in normal page flow.
  const compact = window.matchMedia('(max-width: 800px), (max-height: 520px), (pointer: coarse)');
  const picker = document.currentScript?.hasAttribute('data-mobile-picker');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'kg-mobile';
  toggle.style.cssText = 'min-height:44px;margin:12px auto;padding:8px 18px;border-radius:22px;cursor:pointer';
  if (picker) document.querySelector('main')?.appendChild(toggle);
  let requested = false;
  function requestWidget(manual) {
    if (requested) return;
    requested = true;
    if (manual) start();
    else if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, {once:true});
  }
  function showMobile(open) {
    document.documentElement.classList.toggle('kg-compact', compact.matches);
    document.documentElement.classList.toggle('kg-open', open);
    toggle.style.display = compact.matches ? 'block' : 'none';
    toggle.textContent = open ? '关闭看板娘' : '打开看板娘';
    toggle.setAttribute('aria-expanded', String(open));
    if (open || !compact.matches) requestWidget(open);
  }
  toggle.onclick = () => showMobile(!document.documentElement.classList.contains('kg-open'));
  if (compact.addEventListener) compact.addEventListener('change', () => showMobile(false));
  else compact.addListener(() => showMobile(false));
  showMobile(false);
})();
