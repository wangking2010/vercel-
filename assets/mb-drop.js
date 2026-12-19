/* ============================================================
   镇中记忆宝：拖拽上传补丁

   记忆宝前端是构建产物，改不了源码，所以在页面里挂一段独立脚本：
   把文件直接拖到页面里，就用记忆宝自己的上传接口存进
   /users/<账号>/ 下，然后触发页面刷新。

   不改变记忆宝原有逻辑，卸载只需删掉 memory/index.html 里那一行 script。
   ============================================================ */
(function () {
  "use strict";
  if (window.__mbDropReady) return;
  window.__mbDropReady = true;

  var MAX = 200 * 1024 * 1024;

  function token() {
    try { return localStorage.getItem("mb_token") || ""; } catch (e) { return ""; }
  }

  function userName() {
    try {
      var raw = JSON.parse(localStorage.getItem("mb_user") || "{}");
      return raw && typeof raw.name === "string" ? raw.name : "";
    } catch (e) { return ""; }
  }

  /* ---------- 提示条 ---------- */
  var tip = document.createElement("div");
  tip.id = "mb-drop-tip";
  tip.setAttribute("role", "status");
  tip.style.cssText = [
    "position:fixed", "left:50%", "bottom:26px", "transform:translateX(-50%)",
    "max-width:min(88vw,460px)", "padding:10px 18px", "border-radius:12px",
    "background:rgba(20,24,32,.92)", "color:#fff", "font:13.5px/1.6 system-ui,sans-serif",
    "box-shadow:0 10px 30px rgba(0,0,0,.28)", "z-index:2147483000",
    "opacity:0", "pointer-events:none", "transition:opacity .18s ease",
    "text-align:center", "word-break:break-all"
  ].join(";");
  document.body.appendChild(tip);

  var hideTimer = 0;
  function say(text, stay) {
    tip.textContent = text;
    tip.style.opacity = "1";
    clearTimeout(hideTimer);
    if (!stay) hideTimer = setTimeout(function () { tip.style.opacity = "0"; }, 3200);
  }

  /* ---------- 拖拽高亮 ---------- */
  var halo = document.createElement("div");
  halo.style.cssText = [
    "position:fixed", "inset:0", "pointer-events:none", "z-index:2147482999",
    "border:2px dashed #5b7cfa", "border-radius:14px",
    "background:rgba(91,124,250,.07)", "opacity:0", "transition:opacity .15s ease"
  ].join(";");
  document.body.appendChild(halo);

  var depth = 0;
  function highlight(on) {
    halo.style.opacity = on ? "1" : "0";
  }

  function acceptable(event) {
    var types = event.dataTransfer && event.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, "Files") >= 0;
  }

  function inViewer(node) {
    return !!(node && node.closest && node.closest("#viewer"));
  }

  /* ---------- 接口 ---------- */
  async function api(path, body) {
    var t = token();
    if (!t) throw new Error("请先登录记忆宝再拖文件");
    var response = await fetch("/api/mb" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    var data = await response.json().catch(function () { return null; });
    if (!response.ok || (data && data.error)) {
      throw new Error((data && data.error) || "请求失败（HTTP " + response.status + "）");
    }
    return data;
  }

  function safeName(name) {
    return String(name || "未命名")
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
      .replace(/^[\s.]+|[\s.]+$/g, "")
      .slice(0, 120) || "未命名";
  }

  async function putOnce(path, file) {
    var ticket = await api("/upload/sign", { path: path, create: true, size: file.size });
    if (ticket && ticket.error) throw new Error(ticket.error);
    var put = await fetch(ticket.upload, { method: "PUT", headers: ticket.headers || {}, body: file });
    if (!put.ok) throw new Error("上传失败（HTTP " + put.status + "）");
    await api("/upload/commit", { path: path, create: true, ticket: ticket.ticket });
  }

  async function uploadOne(file, user) {
    var folder = "/users/" + user + "/";
    var path = folder + safeName(file.name);
    try {
      await putOnce(path, file);
      return path;
    } catch (error) {
      if (!/已存在|exists|重复|409/i.test(error.message)) throw error;
      path = folder + Date.now().toString(36) + "-" + safeName(file.name);
      await putOnce(path, file);
      return path;
    }
  }

  function refreshList() {
    var button = document.getElementById("refresh");
    if (button) button.click();
  }

  /* ---------- 主流程 ---------- */
  var busy = false;

  async function handle(files) {
    if (busy) { say("正在上传，请稍等…"); return; }
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    if (!token()) { say("请先登录记忆宝，再拖文件进来"); return; }
    var user = userName();
    if (!user) { say("读不到当前账号，请刷新页面后重试"); return; }

    var big = list.filter(function (f) { return f.size > MAX; });
    if (big.length) {
      say("有 " + big.length + " 个文件超过 200 MB，已跳过", true);
      list = list.filter(function (f) { return f.size <= MAX; });
    }
    if (!list.length) return;

    busy = true;
    var done = 0;
    var failed = [];
    for (var i = 0; i < list.length; i++) {
      say("正在上传 " + (i + 1) + "/" + list.length + "：" + list[i].name, true);
      try {
        await uploadOne(list[i], user);
        done++;
      } catch (error) {
        failed.push(list[i].name + "：" + error.message);
      }
    }
    busy = false;
    refreshList();
    if (!failed.length) say("已保存 " + done + " 个文件到 我的文件", false);
    else if (done) say("已保存 " + done + " 个，失败 " + failed.length + " 个：" + failed[0], true);
    else say("上传失败：" + failed[0], true);
  }

  document.addEventListener("dragenter", function (event) {
    if (!acceptable(event) || inViewer(event.target)) return;
    depth++;
    highlight(true);
  }, true);

  document.addEventListener("dragover", function (event) {
    if (!acceptable(event) || inViewer(event.target)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, true);

  document.addEventListener("dragleave", function (event) {
    if (!acceptable(event)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) highlight(false);
  }, true);

  document.addEventListener("drop", function (event) {
    if (!acceptable(event) || inViewer(event.target)) return;
    event.preventDefault();
    depth = 0;
    highlight(false);
    handle(event.dataTransfer.files);
  }, true);
})();
