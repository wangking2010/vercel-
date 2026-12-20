/* ============================================================
   全站统一导航

   各页面的 <nav class="glass"> 里原本各写各的入口（首页 12 项、
   个人界面 4 项），这里统一替换 .menu 的内容，右侧的按钮区保持
   各页自己的（主题、退出、编辑等）。

   只有管理员会多看到「用户」一项。
   ============================================================ */
(function () {
  "use strict";

  // groups: 0 站内 / 1 工具 / 2 玩；组间由 build() 插入 1px 竖线
  var LINKS = [
    { href: "home.html", label: "主页合集", re: /^\/home\.html$/, g: 0 },
    { href: "profile.html", label: "我的", re: /^\/profile\.html$/, g: 0 },
    { href: "/ai.html", label: "AI 对话", re: /^\/ai(?:\.html|\/)?$/, g: 1 },
    { href: "usage.html", label: "用量与费用", re: /^\/usage\.html$/, g: 1 },
    { href: "image.html", label: "图片工作室", re: /^\/image\.html$/, g: 1 },
    { href: "notes.html", label: "角色笔记", re: /^\/notes(\.html)?$/, g: 1 },
    { href: "chatroom.html", label: "聊天室", re: /^\/chatroom(\.html)?$/, g: 1 },
    { href: "links.html", label: "友情链接", re: /^\/links(?:\.html|\/)?$/, g: 1 },
    { href: "games.html", label: "网站集成", re: /^\/games\.html$/, g: 2 },
    { href: "music.html", label: "音乐律动", re: /^\/music\.html$/, g: 2 },
    { href: "memory/", label: "记忆宝", re: /^\/memory(\/|$)/, g: 2 },
    { href: "wiki", label: "维基阅读", re: /^\/wiki/, g: 2 }
  ];

  function isAdmin() {
    try {
      var raw = JSON.parse(localStorage.getItem("mb_user") || "{}");
      return raw && raw.admin === true;
    } catch (e) {
      return false;
    }
  }

  function build() {
    var nav = document.querySelector("nav.glass");
    if (!nav) return;
    var menu = nav.querySelector(".menu");
    if (!menu) return;

    var path = location.pathname;
    // Warm only public page shells, never API requests or links with parameters.
    const net = navigator.connection;
    if (!net?.saveData && !/2g|3g/.test(net?.effectiveType || '')) {
      const seen = new Set();
      let timer;
      function warm(event) {
        const link = event.target.closest?.('a[href]');
        if (!link || link.hasAttribute('download')) return;
        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin || url.search || url.hash || url.pathname === path ||
          !/^\/(home|ai|games|image|notes|chatroom|links|music|usage)\.html$/.test(url.pathname)) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (seen.size >= 3 || seen.has(url.pathname)) return;
          seen.add(url.pathname);
          const hint = document.createElement('link');
          hint.rel = 'prefetch'; hint.as = 'document'; hint.href = url.pathname;
          document.head.appendChild(hint);
        }, event.type === 'pointerdown' ? 0 : 120);
      }
      document.addEventListener('pointerover', warm, { passive: true });
      document.addEventListener('pointerout', () => clearTimeout(timer));
      document.addEventListener('pointerdown', warm, { passive: true });
    }
    var list = LINKS.slice();
    if (isAdmin()) {
      list.splice(list.length - 1, 0, { href: "users.html", label: "用户", re: /^\/users\.html$/, g: 0 });
    }

    var fragment = document.createDocumentFragment();
    var prevGroup = -1;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      // 组间插入 1px 竖线，视觉上把 13 项归成 3 组
      if (prevGroup !== -1 && item.g !== prevGroup) {
        var sep = document.createElement("i");
        sep.className = "nav-sep";
        fragment.appendChild(sep);
      }
      prevGroup = item.g;
      var a = document.createElement("a");
      a.href = item.href;
      a.textContent = item.label;
      if (item.re.test(path)) {
        a.setAttribute("aria-current", "page");
        a.style.color = "var(--accent)";
      }
      fragment.appendChild(a);
    }
    menu.replaceChildren(fragment);
    function syncOwner(s) {
      menu.querySelector('[data-owner-link]')?.remove();
      if (!s?.owner) return;
      const entry = document.createElement('a');
      entry.href = '/owner.html'; entry.textContent = '站长中心';
      entry.dataset.ownerLink = '1'; menu.prepend(entry);
    }
    syncOwner(window.MB_USER || window.MB?.cachedUser?.());
    document.addEventListener('mb-session', e => syncOwner(e.detail));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build);
  } else {
    build();
  }
})();
