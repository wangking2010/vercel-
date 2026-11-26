/* ============================================================
   全站统一导航

   各页面的 <nav class="glass"> 里原本各写各的入口（首页 12 项、
   个人界面 4 项），这里统一替换 .menu 的内容，右侧的按钮区保持
   各页自己的（主题、退出、编辑等）。

   只有管理员会多看到「用户」一项。
   ============================================================ */
(function () {
  "use strict";

  var LINKS = [
    { href: "index.html", label: "首页", re: /^\/(index\.html)?$/ },
    { href: "memory/", label: "记忆宝", re: /^\/memory(\/|$)/ },
    { href: "words/", label: "忆溯背词", re: /^\/words(\/|$)/ },
    { href: "chatroom.html", label: "聊天室", re: /^\/chatroom(\.html)?$/ },
    { href: "wiki", label: "维基阅读", re: /^\/wiki/ },
    { href: "image.html", label: "图片工作室", re: /^\/image\.html$/ },
    { href: "games.html", label: "小游戏", re: /^\/games\.html$/ },
    { href: "/openwebui", label: "AI 对话", re: /^\/(openwebui|ai\.html)/ },
    { href: "profile.html", label: "我的", re: /^\/profile\.html$/ }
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
      list.splice(list.length - 1, 0, { href: "users.html", label: "用户", re: /^\/users\.html$/ });
    }

    var fragment = document.createDocumentFragment();
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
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
