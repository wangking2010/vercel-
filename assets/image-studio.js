(function () {
  "use strict";

  const $ = id => document.getElementById("studio-" + id);
  const MAX_REFERENCE = 2 * 1024 * 1024;
  const MAX_CABINET = 4 * 1024 * 1024;
  const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
  const token = window.MB && window.MB.token();
  const saved = new Set();
  const saving = new Set();
  const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

  let items = [];
  let current = null;
  let resultBlob = null;
  let resultUrl = "";
  let previewRequest = null;
  let reference = null;
  let referenceUrl = "";
  let referenceVersion = 0;
  let reading = false;
  let generating = false;
  let loadingHistory = false;
  let canGenerate = false;

  function status(id, text = "", kind = "") {
    const node = $(id);
    node.textContent = text;
    node.dataset.kind = kind;
  }

  function updateControls() {
    $("inputs").disabled = !canGenerate || generating;
    $("submit").disabled = reading || loadingHistory;
    $("submit").textContent = generating ? "正在生成…" : reference ? "按提示修改" : "生成图片";
    $("edit").disabled = !canGenerate || generating || !current;
    $("save").disabled = !resultBlob || !current || saving.has(current.id) || saved.has(current.id);
    $("save").textContent = current && saving.has(current.id) ? "正在存入…" : current && saved.has(current.id) ? "已存入文件柜" : "存入文件柜";
    $("refresh").disabled = loadingHistory || generating;
  }

  function verifySession() {
    if (!token || window.MB.token() !== token) throw new Error("登录已失效，请重新登录。");
  }

  async function request(path = "", { body, signal } = {}) {
    verifySession();
    let response;
    try {
      response = await fetch("/api/images" + path, {
        method: body ? "POST" : "GET",
        headers: body ? { Authorization: "Bearer " + token, "Content-Type": "application/json" } : { Authorization: "Bearer " + token },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        redirect: "error",
        signal
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new Error("无法连接图片服务，请检查网络后重试。");
    }
    verifySession();
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const detail = data && typeof data.error === "string" ? data.error : "";
      if (response.status === 401) throw new Error("登录已失效，请重新登录。");
      if (response.status === 429) throw new Error(detail || "请求过于频繁，请稍后再试。");
      if (response.status === 504) throw new Error("生成服务响应超时，可先刷新历史确认是否有新作品。");
      throw new Error(detail || "图片服务请求失败（" + response.status + "）。");
    }
    return response;
  }

  async function rasterType(blob) {
    const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const starts = (...signature) => signature.every((byte, index) => bytes[index] === byte);
    if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
    if (starts(255, 216, 255)) return "image/jpeg";
    if (starts(82, 73, 70, 70) && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return "image/webp";
    return "";
  }

  function readReference(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = () => reject(new Error("无法读取参考图，请重新选择。"));
      reader.onabort = reader.onerror;
      reader.readAsDataURL(file);
    });
  }

  function replaceReference(next, previewBlob = null) {
    const image = $("source-image");
    image.removeAttribute("src");
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
    referenceUrl = previewBlob ? URL.createObjectURL(previewBlob) : "";
    if (referenceUrl) image.src = referenceUrl;
    image.hidden = !referenceUrl;
    reference = next;
    $("source").hidden = !next;
    $("source-name").textContent = next ? next.label : "";
    $("file").value = "";
    updateControls();
  }

  function validItem(item) {
    return !!item && typeof item.id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id);
  }

  function metadata(item) {
    const date = item.created_at ? new Date(item.created_at) : null;
    const size = item.size === "auto" ? "自动尺寸" : item.size && String(item.size).replace("x", " × ");
    return [item.source_id ? "基于历史图编辑" : "作品", size, item.model,
      date && !Number.isNaN(date.getTime()) ? dateFormat.format(date) : ""].filter(Boolean).join(" · ");
  }

  function markCurrent() {
    for (const button of $("history").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(!!current && button.dataset.id === current.id));
    }
  }

  function renderHistory() {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      const title = document.createElement("span");
      const meta = document.createElement("span");
      button.type = "button";
      button.dataset.id = item.id;
      title.textContent = String(item.prompt || "无提示词").replace(/\s+/g, " ");
      meta.className = "studio-hint";
      meta.textContent = metadata(item);
      button.append(title, meta);
      button.addEventListener("click", () => showResult(item, true));
      li.append(button);
      fragment.append(li);
    }
    $("history").replaceChildren(fragment);
    markCurrent();
    status("history-status", items.length ? "" : "还没有作品。生成的图片会出现在这里。");
  }

  function clearResult() {
    if (previewRequest) previewRequest.abort();
    previewRequest = null;
    $("result").hidden = true;
    $("result").removeAttribute("src");
    $("download").hidden = true;
    $("download").removeAttribute("href");
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = "";
    resultBlob = null;
  }

  async function showResult(item, reveal = false) {
    clearResult();
    current = item;
    $("caption").hidden = false;
    $("result-actions").hidden = false;
    $("result-prompt").textContent = item.prompt || "无提示词";
    $("result-meta").textContent = metadata(item);
    $("preview-status").hidden = false;
    status("preview-status", "正在加载图片…");
    status("save-status", saved.has(item.id) ? "已存入私人文件柜。" : "", "success");
    markCurrent();
    updateControls();
    if (reveal) $("result-title").scrollIntoView({ block: "nearest" });

    const controller = new AbortController();
    previewRequest = controller;
    try {
      const response = await request("?id=" + encodeURIComponent(item.id), { signal: controller.signal });
      const blob = await response.blob();
      const mime = await rasterType(blob);
      if (!mime) throw new Error("图片数据无效。");
      if (previewRequest !== controller) return;
      verifySession();
      resultBlob = blob.type === mime ? blob : new Blob([blob], { type: mime });
      resultUrl = URL.createObjectURL(resultBlob);
      $("result").onload = () => {
        if (previewRequest !== controller) return;
        $("result").hidden = false;
        $("preview-status").hidden = true;
        status("preview-status");
      };
      $("result").onerror = () => {
        if (previewRequest !== controller) return;
        status("preview-status", "浏览器无法预览此图片，可尝试下载查看。", "error");
      };
      $("result").src = resultUrl;
      $("download").href = resultUrl;
      $("download").download = filename(item, resultBlob);
      $("download").hidden = false;
      updateControls();
    } catch (error) {
      if (previewRequest === controller) status("preview-status", "加载图片失败：" + error.message, "error");
    }
  }

  function filename(item, blob) {
    return "ai-" + item.id + "." + EXTENSIONS[blob.type];
  }

  async function refreshHistory() {
    if (loadingHistory) return;
    loadingHistory = true;
    updateControls();
    status("history-status", "正在加载历史…");
    try {
      const data = await (await request()).json();
      verifySession();
      if (!data || !Array.isArray(data.items)) throw new Error("图片服务响应格式不正确。");
      canGenerate = data.configured === true && data.canGenerate === true;
      status("access", !data.configured ? "生成服务暂未配置" : !canGenerate ? "当前账号仅可查看历史" : data.free ? "免密钥出图 · 每日 5 次" : "可生成与编辑");
      items = data.items.filter(validItem);
      renderHistory();
      if (!current && items.length) showResult(items[0]);
    } catch (error) {
      canGenerate = false;
      status("access", "无法检查生成服务", "error");
      status("history-status", "加载历史失败：" + error.message, "error");
    } finally {
      loadingHistory = false;
      updateControls();
    }
  }

  $("file").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file || !canGenerate || generating) return;
    const version = ++referenceVersion;
    reading = true;
    updateControls();
    status("form-status");
    try {
      if (!file.size || file.size > MAX_REFERENCE) throw new Error("参考图必须小于或等于 2 MiB，且不能为空。");
      const mime = await rasterType(file);
      if (!mime) throw new Error("请选择 PNG、JPEG 或 WebP 图片。");
      if (version !== referenceVersion) return;
      replaceReference({ file, label: "本地参考图：" + file.name }, file.type === mime ? file : new Blob([file], { type: mime }));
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
    if (!current || !canGenerate || generating) return;
    referenceVersion++;
    reading = false;
    replaceReference({ sourceId: current.id, label: "历史作品：" + (current.prompt || "无提示词") }, resultBlob);
    if (Array.from($("size").options).some(option => option.value === current.size)) $("size").value = current.size;
    $("prompt").placeholder = "例如：保留主体构图，把背景换成晴天的海边。";
    status("form-status", "已选中参考图。请在提示词中说明希望修改什么。", "success");
    $("prompt").focus();
  });

  $("form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!canGenerate || generating || reading || loadingHistory) return;
    const prompt = $("prompt").value.trim();
    if (!prompt) {
      status("form-status", "请填写提示词。", "error");
      $("prompt").focus();
      return;
    }
    const payload = { prompt, size: $("size").value };
    generating = true;
    updateControls();
    status("form-status", "正在生成，请不要关闭页面。图片完成后会保存到历史作品。");
    try {
      if (reference && reference.file) payload.reference = await readReference(reference.file);
      else if (reference && reference.sourceId) payload.source_id = reference.sourceId;
      const data = await (await request("", { body: payload })).json();
      verifySession();
      if (!data || !validItem(data.item)) throw new Error("图片结果格式不正确，可刷新历史确认是否已有新作品。");
      items = [data.item, ...items.filter(item => item.id !== data.item.id)];
      renderHistory();
      status("form-status", "图片已生成，并已保存到历史作品。", "success");
      showResult(data.item, true);
    } catch (error) {
      status("form-status", "未能取得生成结果：" + error.message, "error");
    } finally {
      generating = false;
      updateControls();
    }
  });

  $("save").addEventListener("click", async () => {
    const item = current;
    const blob = resultBlob;
    if (!item || !blob || saving.has(item.id) || saved.has(item.id)) return;
    try {
      if (blob.size > MAX_CABINET) throw new Error("图片超过文件柜 4 MiB 的单文件上限，请下载后压缩再上传。");
      if (!window.Cloud || !Cloud.enabled) throw new Error("文件柜暂不可用，可先下载图片。");
      verifySession();
      saving.add(item.id);
      updateControls();
      status("save-status", "正在存入私人文件柜…");
      const session = await Cloud.ready();
      verifySession();
      if (!session || !Cloud.userId()) throw new Error("无法同步文件柜登录，请刷新后重试。");
      const name = filename(item, blob);
      // 与文件柜页面的十六进制文件名约定保持一致。
      const key = Array.from(new TextEncoder().encode(name), byte => byte.toString(16).padStart(2, "0")).join("");
      await Cloud.fileUpload(blob, key);
      saved.add(item.id);
      if (current === item) status("save-status", "已存入私人文件柜：" + name, "success");
    } catch (error) {
      if (current === item) status("save-status", "保存失败：" + error.message, "error");
    } finally {
      saving.delete(item.id);
      updateControls();
    }
  });

  $("refresh").addEventListener("click", refreshHistory);
  window.addEventListener("storage", event => {
    if (event.key === "mb_token" || event.key === null) {
      if (window.MB.token() !== token) location.reload();
    }
  });
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    clearResult();
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted && window.MB.token() !== token) location.reload();
  });
  refreshHistory();
})();
