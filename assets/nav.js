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
    { href: "index.html", label: "首页", re: /^\/(index\.html)?$/, g: 0 },
    { href: "index.html#notes", label: "笔记", re: /^\/(index\.html)?#notes$/, g: 0 },
    { href: "index.html#guestbook", label: "留言", re: /^\/(index\.html)?#guestbook$/, g: 0 },
    { href: "index.html#contact", label: "联系", re: /^\/(index\.html)?#contact$/, g: 0 },
    { href: "profile.html", label: "我的", re: /^\/profile\.html$/, g: 0 },
    { href: "/openwebui", label: "AI 对话", re: /^\/(openwebui|ai\.html)/, g: 1 },
    { href: "image.html", label: "图片工作室", re: /^\/image\.html$/, g: 1 },
    { href: "chatroom.html", label: "聊天室", re: /^\/chatroom(\.html)?$/, g: 1 },
    { href: "welcome.html?links=1", label: "友情链接", re: /^\/welcome\.html$/, g: 1 },
    { href: "games.html", label: "小游戏", re: /^\/games\.html$/, g: 2 },
    { href: "memory/", label: "记忆宝", re: /^\/memory(\/|$)/, g: 2 },
    { href: "words/", label: "忆溯背词", re: /^\/words(\/|$)/, g: 2 },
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
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build);
  } else {
    build();
  }
})();
