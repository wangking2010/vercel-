(function () {
  "use strict";

  const $ = id => document.getElementById("studio-" + id);
  const MAX_REFERENCE = 2 * 1024 * 1024;
  const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
  const token = window.MB && window.MB.token();
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

  let items = [];
  let current = null;
  let reference = null;
  let referenceUrl = "";
  let referenceVersion = 0;
  let reading = false;
  let generating = false;
  let saving = false;
  let canGenerate = false;
  let dailyLimit = 5;
  const saved = new Set();

  function status(id, text = "", kind = "") {
    const node = $(id);
    if (!node) return;
    node.textContent = text;
    node.dataset.kind = kind;
  }

  function verifySession() {
    if (!token || (window.MB && window.MB.token() !== token)) throw new Error("登录已失效，请重新登录。");
  }

  function updateControls() {
    $("inputs").disabled = !canGenerate || generating;
    $("submit").disabled = reading || generating || !canGenerate;
    $("submit").textContent = generating ? "正在生成…" : reference ? "按提示修改" : "生成图片";
    $("edit").disabled = generating || !current;
    $("save").disabled = !current || saving || saved.has(current.id);
    $("save").textContent = saving ? "正在保存…" : current && saved.has(current.id) ? "已存到记忆宝" : "存到记忆宝";
  }

  /* ---------------- 接口 ---------------- */

  async function call(path, { method = "GET", body } = {}) {
    verifySession();
    let response;
    try {
      response = await fetch("/api/images" + path, {
        method,
        headers: body
          ? { Authorization: "Bearer " + token, "Content-Type": "application/json" }
          : { Authorization: "Bearer " + token },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        redirect: "error"
      });
    } catch (error) {
      throw new Error("无法连接图片服务，请检查网络后重试。");
    }
    if (!response.ok) {
      let detail = "";
      try {
        const data = await response.json();
        if (data && typeof data.error === "string") detail = data.error;
      } catch (_) { /* 非 JSON 错误 */ }
      if (response.status === 401) throw new Error("登录已失效，请重新登录。");
      if (response.status === 429) throw new Error(detail || "请求过于频繁，请稍后再试。");
      if (response.status === 504) throw new Error("生成服务响应超时，请稍后重试。");
      throw new Error(detail || "图片服务请求失败（" + response.status + "）。");
    }
    return response;
  }

  async function loadConfig() {
    const data = await (await call("")).json();
    canGenerate = data.canGenerate === true;
    dailyLimit = Number(data.dailyLimit) || 5;
    const badge = data.free
      ? "免密钥通道 · 每日 " + dailyLimit + " 次"
      : data.configured
        ? "密钥已配置 · 每日 " + dailyLimit + " 次"
        : "生成服务未就绪";
    status("access", badge, data.configured ? "" : "error");
    $("key").hidden = data.canEditKey !== true;
    if (data.canEditKey !== true) $("key").open = false;
    status("key-status", data.hasSavedKey ? "当前使用服务端保存的密钥（由 " + (data.keyOwner || "管理员") + " 配置）" : "");
    /* 服务端没有可用的加密材料时，提前说清楚，不让用户白点保存 */
    const save = $("key-save");
    if (data.canStoreKey === false) {
      save.disabled = true;
      status("key-status", "服务端缺少加密材料，暂时无法保存密钥。", "error");
    } else {
      save.disabled = false;
    }
    return data;
  }

  async function loadModels() {
    try {
      const data = await (await call("?models=1")).json();
      const list = Array.isArray(data.models) ? data.models : [];
      const select = $("model");
      const keep = select.value;
      select.replaceChildren(new Option("自动（推荐）", ""));
      for (const name of list) select.appendChild(new Option(name, name));
      select.value = list.includes(keep) ? keep : "";
      status("model-help", list.length ? "共 " + list.length + " 个可用模型。" : "没有读到模型列表，将使用默认模型。");
    } catch (error) {
      status("model-help", "读取模型列表失败：" + error.message);
    }
  }

  /* ---------------- 参考图 ---------------- */

  function readBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = () => reject(new Error("无法读取参考图，请重新选择。"));
      reader.readAsDataURL(blob);
    });
  }

  async function rasterType(blob) {
    const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const starts = (...sig) => sig.every((b, i) => bytes[i] === b);
    if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
    if (starts(255, 216, 255)) return "image/jpeg";
    if (starts(82, 73, 70, 70) && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return "image/webp";
    return "";
  }

  function replaceReference(blob, label) {
    const image = $("source-image");
    image.removeAttribute("src");
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
    referenceUrl = blob ? URL.createObjectURL(blob) : "";
    if (referenceUrl) image.src = referenceUrl;
    image.hidden = !referenceUrl;
    reference = blob ? { blob, label } : null;
    $("source").hidden = !blob;
    $("source-name").textContent = blob ? label : "";
    $("file").value = "";
    updateControls();
  }

  /* ---------------- 作品 ---------------- */

  function metadata(item) {
    const date = item.at ? new Date(item.at) : null;
    const size = item.size === "auto" ? "自动尺寸" : String(item.size || "").replace("x", " × ");
    return [size, item.model, date ? dateFormat.format(date) : ""].filter(Boolean).join(" · ");
  }

  function renderItems() {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.id = item.id;
      button.setAttribute("aria-pressed", String(!!current && current.id === item.id));
      if (item.url) {
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = "";
        img.loading = "lazy";
        button.appendChild(img);
      }
      const title = document.createElement("span");
      title.textContent = String(item.prompt || "无提示词").replace(/\s+/g, " ");
      const meta = document.createElement("span");
      meta.className = "studio-hint";
      meta.textContent = metadata(item);
      button.append(title, meta);
      button.addEventListener("click", () => showItem(item));
      li.appendChild(button);
      fragment.appendChild(li);
    }
    $("history").replaceChildren(fragment);
    status("history-status", items.length ? "" : "此处显示本页作品；生成记录可在站内 AI 的「图片工作室」历史查看。");
  }

  function showItem(item) {
    current = item;
    $("result").hidden = false;
    $("result").src = item.url;
    $("preview-status").hidden = true;
    status("preview-status");
    $("caption").hidden = false;
    $("result-prompt").textContent = item.prompt || "无提示词";
    $("result-meta").textContent = metadata(item);
    $("result-actions").hidden = false;
    $("download").href = item.url;
    $("download").download = "ai-" + item.id + "." + (EXT[item.blob.type] || "png");
    $("download").hidden = false;
    status("save-status", saved.has(item.id) ? "已存到记忆宝。" : "", "success");
    renderItems();
    updateControls();
  }

  /* ---------------- 生成 ---------------- */

  $("file").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file || generating) return;
    const version = ++referenceVersion;
    reading = true;
    updateControls();
    status("form-status");
    try {
      if (!file.size || file.size > MAX_REFERENCE) throw new Error("参考图必须小于或等于 2 MiB，且不能为空。");
      const mime = await rasterType(file);
      if (!mime) throw new Error("请选择 PNG、JPEG 或 WebP 图片。");
      if (version !== referenceVersion) return;
      replaceReference(file.type === mime ? file : new Blob([file], { type: mime }), "本地参考图：" + file.name);
    } catch (error) {
      if (version !== referenceVersion) return;
      event.target.value = "";
      status("form-status", error.message + (reference ? " 前一张参考图未移除。" : ""), "error");
    } finally {
      if (version === referenceVersion) {
        reading = false;
        updateControls();
      }
    }
  });

  $("clear-source").addEventListener("click", () => {
    referenceVersion++;
    reading = false;
    replaceReference(null);
    status("form-status");
  });

  $("edit").addEventListener("click", () => {
    if (!current || generating) return;
    referenceVersion++;
    replaceReference(current.blob, "当前作品");
    if (Array.from($("size").options).some(o => o.value === current.size)) $("size").value = current.size;
    $("prompt").placeholder = "例如：保留主体构图，把背景换成晴天的海边。";
    status("form-status", "已选中参考图。请在提示词里说明要改什么。", "success");
    $("prompt").focus();
  });

  $("form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!canGenerate || generating || reading) return;
    const prompt = $("prompt").value.trim();
    if (!prompt) {
      status("form-status", "请填写提示词。", "error");
      $("prompt").focus();
      return;
    }
    const payload = { prompt, size: $("size").value };
    if ($("model").value) payload.model = $("model").value;
    generating = true;
    updateControls();
    status("form-status", "正在生成，通常需要 10–30 秒…");
    try {
      if (reference && reference.blob) payload.reference = await readBase64(reference.blob);
      const response = await call("", { method: "POST", body: payload });
      const blob = await response.blob();
      const mime = await rasterType(blob);
      if (!mime) throw new Error("返回的不是有效图片。");
      verifySession();
      const model = decodeURIComponent(response.headers.get("X-Image-Model") || "");
      const left = response.headers.get("X-Quota-Left");
      const item = {
        id: "w" + Date.now().toString(36) + "-" + crypto.randomUUID(),
        prompt,
        size: payload.size,
        model,
        at: Date.now(),
        blob: blob.type === mime ? blob : new Blob([blob], { type: mime }),
        url: ""
      };
      item.url = URL.createObjectURL(item.blob);
      items = [item, ...items];
      renderItems();
      showItem(item);
      status("form-status", "已生成。" + (left !== null ? "今日还剩 " + left + " 次。" : ""), "success");
      recordHistory(item);
    } catch (error) {
      status("form-status", "生成失败：" + error.message, "error");
    } finally {
      generating = false;
      updateControls();
    }
  });

  /* ---------------- 存到记忆宝 ---------------- */

  function safeName(name) {
    return String(name).replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60) || "image";
  }

  async function mbCall(path, body) {
    verifySession();
    return window.MB.api(path, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      json: body,
      cache: "no-store",
      redirect: "error"
    });
  }

  let historyWrites = Promise.resolve();
  function recordHistory(item, path) {
    historyWrites = historyWrites.then(async () => {
      try {
        await mbCall("/ai-history", { id: item.id, source: "image", title: item.prompt, model: item.model, size: item.size, path });
        status("history-status", "生成记录已同步到站内 AI。");
      } catch (_) {
        status("history-status", path ? "原图已收藏，但历史中的作品链接未同步。" : "图片已生成，但生成记录未同步。", "error");
      }
    });
  }

  $("save").addEventListener("click", async () => {
    const item = current;
    if (!item || saving || saved.has(item.id)) return;
    saving = true;
    updateControls();
    status("save-status", "正在保存到记忆宝…");
    try {
      verifySession();
      const session = await window.MB.session(true);
      verifySession();
      const user = session && session.user;
      if (typeof user !== "string" || !/^[a-z0-9_-]{3,24}$/.test(user)) throw new Error("无法确认登录账号，请重新登录。");
      const ext = EXT[item.blob.type] || "png";
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const path = "/users/" + user + "/图片工作室/" + stamp + "-" + safeName(item.prompt.slice(0, 24)) + "." + ext;
      const ticket = await mbCall("/upload/sign", { path, create: true, size: item.blob.size });
      if (ticket && ticket.error) throw new Error(ticket.error);
      verifySession();
      const put = await fetch(ticket.upload, { method: "PUT", headers: ticket.headers || {}, body: item.blob, redirect: "error" });
      if (!put.ok) throw new Error("上传失败（HTTP " + put.status + "）");
      await mbCall("/upload/commit", { path, create: true, ticket: ticket.ticket });
      saved.add(item.id);
      status("save-status", "已存到记忆宝 → 图片工作室/" + path.split("/").pop(), "success");
      recordHistory(item, path);
    } catch (error) {
      status("save-status", "保存失败：" + error.message, "error");
    } finally {
      saving = false;
      updateControls();
    }
  });

  /* ---------------- 密钥 ---------------- */

  $("key-save").addEventListener("click", async () => {
    const key = $("key-value").value.trim();
    const base = $("key-base").value.trim();
    if (!key) {
      status("key-status", "请先粘贴密钥。", "error");
      $("key-value").focus();
      return;
    }
    $("key-save").disabled = true;
    status("key-status", "正在保存…");
    try {
      await call("", { method: "POST", body: base ? { action: "key", key, base } : { action: "key", key } });
      $("key-value").value = "";
      status("key-status", "已保存。全站登录用户现在都能出图。", "success");
      await loadConfig();
      await loadModels();
    } catch (error) {
      status("key-status", "保存失败：" + error.message, "error");
    } finally {
      $("key-save").disabled = false;
    }
  });

  $("key-clear").addEventListener("click", async () => {
    $("key-clear").disabled = true;
    status("key-status", "正在清除…");
    try {
      await call("", { method: "DELETE" });
      status("key-status", "已清除，已退回免密钥通道。", "success");
      await loadConfig();
      await loadModels();
    } catch (error) {
      status("key-status", "清除失败：" + error.message, "error");
    } finally {
      $("key-clear").disabled = false;
    }
  });

  /* ---------------- 清空 / 生命周期 ---------------- */

  $("refresh").addEventListener("click", () => {
    if (!items.length) return;
    for (const item of items) if (item.url) URL.revokeObjectURL(item.url);
    items = [];
    current = null;
    saved.clear();
    $("result").hidden = true;
    $("result").removeAttribute("src");
    $("download").hidden = true;
    $("caption").hidden = true;
    $("result-actions").hidden = true;
    status("save-status");
    status("preview-status", "生成图片后会出现在这里。");
    $("preview-status").hidden = false;
    renderItems();
    updateControls();
  });

  window.addEventListener("storage", event => {
    if (event.key === "mb_token" || event.key === null) {
      if (window.MB.token() !== token) location.reload();
    }
  });

  window.addEventListener("pagehide", () => {
    for (const item of items) if (item.url) URL.revokeObjectURL(item.url);
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
  });

  (async function init() {
    status("preview-status", "正在检查生成服务…");
    try {
      await loadConfig();
      updateControls();
      loadModels();
    } catch (error) {
      canGenerate = false;
      status("access", "无法检查生成服务", "error");
      status("preview-status", error.message, "error");
      updateControls();
    }
  })();
})();
