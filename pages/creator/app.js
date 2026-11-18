'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const difficultyNames = { medium: '中等', hard: '困难', nightmare: '噩梦' };
let currentState = null;
let busy = false;
let connected = false;
let setupVisible = false;
let configBusy = false;
let configLoaded = false;
let configured = null;
let configRequest = null;
let restoreRequest = null;
let streamedEntry = null;
let activeRequestController = null;

function showToast(message, error = false) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.error = String(error);
  toast.setAttribute('role', error ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭通知');
  close.addEventListener('click', () => toast.remove());
  toast.append(text, close);
  $('#toast-region').append(toast);
  if (!error) setTimeout(() => toast.remove(), 6500);
}

function printable(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

function isState(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    value.world && typeof value.world === 'object' && Array.isArray(value.history) &&
    ['active', 'won', 'lost'].includes(value.status);
}

function extractState(payload) {
  const value = payload && Object.prototype.hasOwnProperty.call(payload, 'state') ? payload.state : payload;
  if (value === null || isState(value)) return value;
  throw new Error('服务器返回的存档格式不正确，请检查服务响应。');
}

async function responseError(response) {
  const fallback = `请求失败（HTTP ${response.status}）`;
  try {
    const text = await response.text();
    try {
      const data = JSON.parse(text);
      return typeof data.message === 'string' ? data.message : typeof data.error === 'string' ? data.error : fallback;
    } catch {
      return text && !text.trimStart().startsWith('<') ? text.slice(0, 400) : fallback;
    }
  } catch {
    return fallback;
  }
}

async function requestJSON(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120000);
  try {
    const response = await fetch(url, { ...options, cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(await responseError(response));
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      throw new Error('服务器未返回有效 JSON，请确认页面由游戏服务提供。');
    }
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('请求超时，请检查本地服务或 AI 接口。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function jsonOptions(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function syncViews() {
  $('#boot-panel').hidden = connected || !restoreRequest;
  $('#connection-panel').hidden = connected || Boolean(restoreRequest);
  $('#setup-view').hidden = !connected || Boolean(currentState && !setupVisible);
  $('#game-view').hidden = !connected || !currentState || setupVisible;
  $('#resume-game').hidden = !currentState;
}

function updateControls() {
  const active = currentState?.status === 'active';
  const pending = Boolean(currentState?.pending);
  const actionLocked = busy || !connected || !active || pending;
  $$('#setup-form input, #setup-form textarea, #setup-form button').forEach(el => { el.disabled = busy || !connected; });
  $('#fill-example').disabled = busy || !connected;
  $('#action-kinds').disabled = actionLocked;
  $('#action-text').disabled = actionLocked;
  $$('.prompt').forEach(el => { el.disabled = actionLocked; });
  $('#send-button').disabled = actionLocked;
  $('#confirm-action').disabled = busy || !connected || !active;
  $('#cancel-action').disabled = busy || !connected || !active;
  $$('.import-trigger').forEach(el => { el.disabled = busy; });
  ['restart-button', 'ending-restart', 'resume-game', 'retry-connect'].forEach(id => { $(`#${id}`).disabled = busy; });
  $('#export-save').disabled = busy || !currentState || !connected;
  $('#export-world').disabled = busy || !currentState || !connected;
  const reason = busy ? '正在等待世界回应，请稍候……' : !connected ? '连接中断，请先恢复连接。' : pending ? '请先确认或取消上方报价，再继续行动。' : !active ? '故事已经结束。你可以导出存档，或重新开局。' : '';
  $('#composer-lock').textContent = reason;
  $('#composer-lock').hidden = !reason;
  $('#start-button').textContent = busy ? '正在书写，请稍候……' : '落笔，进入世界 →';
  $('#send-button').textContent = busy ? '等待回应……' : getKind() === 'wait' ? '等待一天 →' : '写下行动 →';
  $('#confirm-action').textContent = busy ? '处理中……' : '确认改写';
}

function setBusy(value) {
  busy = value;
  $('#main').setAttribute('aria-busy', String(value));
  updateControls();
}

function appendEntry(role, text, streaming = false) {
  const entry = document.createElement('article');
  entry.className = 'story-entry';
  entry.dataset.role = role === 'user' ? 'user' : role === 'system' ? 'system' : 'assistant';
  if (streaming) entry.dataset.streaming = 'true';
  const label = document.createElement('span');
  label.className = 'entry-label';
  label.textContent = role === 'user' ? '你的行动' : role === 'system' ? '世界提示' : '世界的回响';
  const paragraph = document.createElement('p');
  paragraph.className = 'entry-text';
  paragraph.textContent = printable(text, '');
  entry.append(label, paragraph);
  $('#story').append(entry);
  return { entry, paragraph };
}

function renderHistory() {
  $('#story').replaceChildren();
  streamedEntry = null;
  if (!currentState?.history.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-story';
    empty.textContent = '故事的第一页，正在等待落笔。';
    $('#story').append(empty);
    return;
  }
  currentState.history.forEach(item => {
    if (item && typeof item === 'object') appendEntry(item.role, item.text);
  });
}

function renderWorld() {
  const container = $('#world-content');
  container.replaceChildren();
  const world = currentState?.world;
  $('#world-title').textContent = printable(world?.name, '世界观');
  if (!world) {
    const empty = document.createElement('p');
    empty.textContent = '尚未创建世界。';
    container.append(empty);
    return;
  }
  const fields = [['world', '基本世界观'], ['power', '战力体系'], ['character', '你的角色'], ['goal', '故事目标'], ['boundaries', '内容边界'], ['expanded', '展开后的世界']];
  fields.forEach(([key, title]) => {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    const content = document.createElement('p');
    heading.textContent = title;
    content.textContent = printable(world[key], '尚未填写');
    section.append(heading, content);
    container.append(section);
  });
}

function applyState(state) {
  currentState = state;
  connected = true;
  if (state) {
    setupVisible = false;
    $('#game-title').textContent = printable(state.world.name, '未命名的世界');
    $('#stat-day').textContent = printable(state.day);
    $('#stat-points').textContent = printable(state.points);
    $('#stat-hostility').textContent = printable(state.hostility);
    $('#stat-difficulty').textContent = difficultyNames[state.difficulty] || printable(state.difficulty);
    $('#turn-label').textContent = `回合 ${printable(state.turn)}`;
    $('#game-status').textContent = { active: '进行中', won: '目标达成', lost: '故事终结' }[state.status];
    $('#game-status').dataset.status = state.status;
    const pending = state.pending;
    $('#pending-panel').hidden = !pending;
    if (pending) {
      $('#pending-action').textContent = printable(pending.action, '等待确认的行动');
      $('#pending-reason').textContent = printable(pending.reason, '');
      $('#pending-reason').hidden = !pending.reason;
      $('#pending-quote').textContent = `【此行为需要百分之 ${printable(pending.cost)} 点数，目前有百分之 ${printable(state.points)} 点数，是否确认？】`;
    }
    $('#ending-panel').hidden = state.status === 'active';
    $('#ending-title').textContent = state.status === 'won' ? '这一页，写到了你想去的地方。' : '故事在这里，暂时合上。';
    $('#ending-copy').textContent = state.status === 'won' ? '目标已经达成。留一份存档，记住你走过的路。' : '这次旅程已经结束。你仍然可以保存这段故事，再从一个新的念头开始。';
    renderHistory();
  }
  renderWorld();
  syncViews();
  updateControls();
}

async function restoreState() {
  if (restoreRequest) return restoreRequest;
  restoreRequest = (async () => {
    try {
      const payload = await requestJSON('/api/state');
      const state = extractState(payload);
      applyState(state);
      return state;
    } catch (error) {
      connected = false;
      $('#connection-message').textContent = `无法读取当前存档：${error.message || '网络连接失败'}。请确认本地游戏服务已运行，再重新连接。`;
      throw error;
    } finally {
      restoreRequest = null;
      syncViews();
      updateControls();
    }
  })();
  syncViews();
  return restoreRequest;
}

async function recoverAfterFailure(error) {
  showToast(error.message || '网络请求失败，请检查连接。', true);
  $('#stream-status').hidden = false;
  $('#stream-status').textContent = '正在从服务器恢复最新进度……';
  try {
    await restoreState();
    showToast('已同步服务器进度。请查看最新记录后再决定下一步。');
  } catch (restoreError) {
    showToast(`进度恢复失败：${restoreError.message || '网络不可用'}。草稿会保留，请重新连接。`, true);
  }
}

// 按行消费 SSE，保留半行、跨包 CRLF 和多行 data，最后刷新 UTF-8 解码器。
function createSSEParser(onEvent) {
  let buffer = '';
  let dataLines = [];
  let firstLine = true;
  function dispatch() {
    if (!dataLines.length) return;
    const data = dataLines.join('\n');
    dataLines = [];
    let event;
    try { event = JSON.parse(data); } catch { throw new Error('收到无法解析的流式数据，请重新同步进度。'); }
    onEvent(event);
  }
  function consumeLine(line) {
    if (firstLine) { line = line.replace(/^\uFEFF/, ''); firstLine = false; }
    if (line === '') { dispatch(); return; }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
  }
  return {
    push(chunk, final = false) {
      buffer += chunk;
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        if (buffer[i] !== '\n' && buffer[i] !== '\r') continue;
        if (buffer[i] === '\r' && i === buffer.length - 1 && !final) break;
        consumeLine(buffer.slice(start, i));
        if (buffer[i] === '\r' && buffer[i + 1] === '\n') i++;
        start = i + 1;
      }
      buffer = buffer.slice(start);
      if (buffer.length > 2000000) throw new Error('流式响应过长且缺少事件分隔，请检查服务器。');
      if (final) {
        if (buffer) consumeLine(buffer);
        buffer = '';
        dispatch();
      }
    }
  };
}

async function streamRequest(url, body) {
  const controller = new AbortController();
  activeRequestController = controller;
  let timeout;
  let reader;
  let stateReceived = false;
  let finalState = null;
  function resetTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(() => controller.abort(), 120000);
  }
  $('#stream-status').hidden = false;
  $('#stream-status').textContent = '世界正在回应……';
  streamedEntry = null;
  resetTimeout();
  try {
    const response = await fetch(url, { ...jsonOptions(body), signal: controller.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' } });
    if (!response.ok) throw new Error(await responseError(response));
    if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      throw new Error('服务器没有返回 SSE 事件流，正在尝试恢复进度。');
    }
    const parser = createSSEParser(event => {
      if (!event || typeof event !== 'object') throw new Error('服务器返回了无效的流式事件。');
      if (event.type === 'error') throw new Error(printable(event.message, '本次行动未能完成。'));
      if (event.type === 'state') {
        if (!isState(event.state)) throw new Error('流中的存档状态格式不正确。');
        finalState = event.state;
        stateReceived = true;
        applyState(event.state);
      } else if (event.type === 'text') {
        if (typeof event.text !== 'string') throw new Error('流中的文本格式不正确。');
        if (!event.text) return;
        if (!streamedEntry) {
          $('.empty-story')?.remove();
          streamedEntry = appendEntry('assistant', '', true);
        }
        streamedEntry.paragraph.append(document.createTextNode(event.text));
      }
    });
    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    while (true) {
      const { value, done } = await reader.read();
      resetTimeout();
      if (done) { parser.push(decoder.decode(), true); break; }
      parser.push(decoder.decode(value, { stream: true }));
    }
    if (stateReceived) applyState(finalState);
    else await restoreState();
  } catch (error) {
    controller.abort();
    if (error.name === 'AbortError') throw new Error('等待世界回应超时，请检查 AI 接口或本地服务。');
    throw error;
  } finally {
    clearTimeout(timeout);
    if (reader) { try { await reader.cancel(); } catch { /* 连接中断后无需重复报告取消错误。 */ } reader.releaseLock(); }
    activeRequestController = null;
    if (streamedEntry) delete streamedEntry.entry.dataset.streaming;
    streamedEntry = null;
  }
}

function getKind() {
  return $('input[name="kind"]:checked')?.value || 'normal';
}

function updateActionHint() {
  const kind = getKind();
  $('#action-text').required = kind !== 'wait';
  $('#action-label').textContent = kind === 'rewrite' ? '你想改写现实中的哪一处？' : kind === 'wait' ? '等待一天（可补充等待时的打算）' : '接下来，你想做什么？';
  $('#action-text').placeholder = kind === 'rewrite' ? '描述具体的改变。世界会先给出报价，等待你确认。' : kind === 'wait' ? '可留空；提交后由服务器推进时间与结算。' : '用自己的话描述行动、对话或想要改写的细节。';
  updateControls();
}

async function runAction(url, payload, clearDraft = false) {
  if (busy || !connected) return;
  setBusy(true);
  try {
    await streamRequest(url, payload);
    if (clearDraft) $('#action-text').value = '';
    $('#stream-status').textContent = '最新进度已同步。';
  } catch (error) {
    await recoverAfterFailure(error);
  } finally {
    setBusy(false);
    $('#stream-status').hidden = true;
  }
}

function renderMode() {
  const label = $('#mode-label');
  label.textContent = configured === null ? '模式暂未读取' : configured ? 'AI 模式' : '内置剧情模式';
  label.dataset.configured = String(configured);
}

function updateConfigControls() {
  $$('#config-form input, #config-form button').forEach(el => { el.disabled = configBusy || !configLoaded; });
  $('#reload-config').disabled = configBusy;
  $('#save-config').textContent = configBusy ? '请稍候……' : '保存设置';
}

async function loadConfig() {
  if (configRequest) return configRequest;
  configBusy = true;
  updateConfigControls();
  configRequest = (async () => {
    try {
      const config = await requestJSON('/api/config');
      if (!config || typeof config.configured !== 'boolean') throw new Error('AI 配置格式不正确。');
      configured = config.configured;
      configLoaded = true;
      $('#base-url').value = typeof config.baseUrl === 'string' ? config.baseUrl : '';
      $('#model').value = typeof config.model === 'string' ? config.model : '';
      $('#api-key').value = '';
      $('#config-status').textContent = configured ? '当前使用 AI 模式。新设置将用于后续请求。' : '当前使用内置剧情模式。填写接口与模型可配置 AI。';
      renderMode();
    } catch (error) {
      $('#config-status').textContent = `配置读取失败：${error.message || '网络连接不可用'}`;
      if (!configLoaded) configured = null;
      renderMode();
      showToast('无法读取 AI 配置，请稍后重新读取。', true);
    } finally {
      configBusy = false;
      configRequest = null;
      updateConfigControls();
    }
  })();
  return configRequest;
}

function openDialog(id) {
  const dialog = document.getElementById(id);
  if (!dialog || dialog.open) return;
  if (id === 'world-dialog') renderWorld();
  dialog.showModal();
  if (id === 'config-dialog') {
    if (!configLoaded) void loadConfig();
    else updateConfigControls();
  }
}

function askConfirmation(title, message, button = '继续') {
  const dialog = $('#confirm-dialog');
  if (dialog.open) return Promise.resolve(false);
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  $('#confirm-yes').textContent = button;
  return new Promise(resolve => {
    let accepted = false;
    const accept = () => { accepted = true; dialog.close(); };
    $('#confirm-yes').addEventListener('click', accept);
    dialog.addEventListener('close', () => {
      $('#confirm-yes').removeEventListener('click', accept);
      resolve(accepted);
    }, { once: true });
    dialog.showModal();
  });
}

async function restart() {
  if (busy || !currentState) return;
  const confirmed = await askConfirmation('重新开局？', '即将回到世界创建页。提交新的世界后，服务器将替换当前进度；建议先导出存档。', '前往新开局');
  if (!confirmed || busy) return;
  setupVisible = true;
  syncViews();
  updateControls();
  window.scrollTo({ top: 0, behavior: 'auto' });
  $('#world-name').focus();
}

async function exportFile(url, fallback) {
  if (busy || !currentState) return;
  setBusy(true);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error(await responseError(response));
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') || '';
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const plain = /filename="([^"]+)"|filename=([^;]+)/i.exec(disposition);
    let filename = plain ? (plain[1] || plain[2]).trim() : fallback;
    if (encoded) { try { filename = decodeURIComponent(encoded[1]); } catch { filename = fallback; } }
    filename = filename.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 160) || fallback;
    const objectURL = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectURL;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectURL), 60000);
    showToast('导出文件已准备好。');
  } catch (error) {
    showToast(error.name === 'AbortError' ? '导出超时，请稍后重试。' : error.message || '导出失败。', true);
  } finally {
    clearTimeout(timeout);
    setBusy(false);
  }
}

$$('[data-open]').forEach(button => button.addEventListener('click', () => openDialog(button.dataset.open)));
$$('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#config-dialog').addEventListener('close', () => { $('#api-key').value = ''; });
$('#retry-connect').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try { await restoreState(); } catch (error) { showToast(error.message || '连接失败。', true); }
  finally { setBusy(false); }
});
$('#fill-example').addEventListener('click', async () => {
  if (busy) return;
  const fields = ['name', 'world', 'power', 'character', 'goal', 'boundaries'];
  const form = $('#setup-form');
  if (fields.some(key => form.elements.namedItem(key).value.trim())) {
    if (!await askConfirmation('填入示例？', '示例会替换创建表单中已有的文字，且不会自动开始游戏。', '替换为示例')) return;
  }
  if (busy) return;
  const example = {
    name: '遗忘之城',
    world: '一座漂浮在云海上的城市，所有文字在七天后都会消失。人们靠口述传承记忆，唯有中央旧图书馆的书页能够保存过去。城市正缓缓下沉。',
    power: '少数人能够将记忆化为短暂的实体。越清晰的记忆越稳定，使用力量会暂时忘记相关往事；任何人都无法凭空创造自己未曾见过的事物。',
    character: '我是旧图书馆的年轻修复师，擅长观察和修补旧物，却忘记了自己的来历。随身带着一张不会褪色的空白纸。',
    goal: '在城市沉入云海之前，找出文字消失的原因，为居民留下一份不会遗忘的历史。',
    boundaries: '叙事温柔克制，重视探索与人物交流；不出现血腥描写，不替我做关键决定。'
  };
  fields.forEach(key => { form.elements.namedItem(key).value = example[key]; });
  form.elements.namedItem('difficulty').value = 'medium';
  showToast('示例已填入。可以自由修改，再手动开始。');
});
$('#setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !connected) return;
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const body = Object.fromEntries(['world', 'power', 'character', 'goal', 'boundaries', 'difficulty', 'name'].map(key => [key, String(data.get(key) || '').trim()]));
  if (['world', 'power', 'character', 'goal'].some(key => !body[key])) { showToast('请填写世界观、战力体系、角色和目标，内容不能只有空格。', true); return; }
  setBusy(true);
  try {
    const result = await requestJSON('/api/start', jsonOptions(body));
    const state = extractState(result);
    if (!state) throw new Error('开局后未收到存档状态。');
    applyState(state);
    if (!state.history.length && typeof result.text === 'string' && result.text) {
      $('.empty-story')?.remove();
      appendEntry('assistant', result.text);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
    $('#game-title').setAttribute('tabindex', '-1');
    $('#game-title').focus({ preventScroll: true });
  } catch (error) {
    await recoverAfterFailure(error);
  } finally { setBusy(false); $('#stream-status').hidden = true; }
});
$('#resume-game').addEventListener('click', () => { setupVisible = false; syncViews(); });
$$('input[name="kind"]').forEach(input => input.addEventListener('change', updateActionHint));
$$('.prompt').forEach(button => button.addEventListener('click', () => {
  if (busy || !connected || currentState?.pending || currentState?.status !== 'active') return;
  const text = button.dataset.prompt;
  const input = $('#action-text');
  const prefix = input.value.trim() ? '\n' : '';
  input.value = (input.value + prefix + text).slice(0, input.maxLength);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}));
$('#action-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !connected || currentState?.pending || currentState?.status !== 'active') return;
  const text = $('#action-text').value.trim();
  const kind = getKind();
  if (!text && kind !== 'wait') { showToast('请先写下你想采取的行动。', true); $('#action-text').focus(); return; }
  await runAction('/api/action', { text, kind }, true);
});
$('#confirm-action').addEventListener('click', () => {
  if (!currentState?.pending || currentState.status !== 'active' || busy) return;
  void runAction('/api/confirm', { id: currentState.pending.id, confirm: true });
});
$('#cancel-action').addEventListener('click', () => {
  if (!currentState?.pending || currentState.status !== 'active' || busy) return;
  void runAction('/api/confirm', { id: currentState.pending.id, confirm: false });
});
$('#jump-latest').addEventListener('click', () => {
  const destination = $('#pending-panel').hidden ? $('#story').lastElementChild : $('#pending-panel');
  if (!destination) return;
  destination.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  destination.setAttribute('tabindex', '-1');
  destination.focus({ preventScroll: true });
});
$('#restart-button').addEventListener('click', restart);
$('#ending-restart').addEventListener('click', restart);
$('#export-world').addEventListener('click', () => exportFile('/api/world/export', '1-percent-world.json'));
$('#export-save').addEventListener('click', () => exportFile('/api/export', '1-percent-save.json'));
$$('.import-trigger').forEach(button => button.addEventListener('click', () => { if (!busy) $('#import-file').click(); }));
$('#import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || busy) return;
  if (file.size > 20 * 1024 * 1024) { showToast('存档超过 20 MB，请选择有效的游戏 JSON 存档。', true); return; }
  let raw;
  try {
    raw = await file.text();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
  } catch { showToast('无法读取存档：请选择有效的 JSON 文件。', true); return; }
  if (!await askConfirmation('导入存档？', `即将导入「${file.name}」。这会替换服务器上的当前进度，建议先导出备份。`, '确认导入')) return;
  if (busy) return;
  setBusy(true);
  try {
    const result = await requestJSON('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
    if (result && (Object.prototype.hasOwnProperty.call(result, 'state') || isState(result))) {
      const state = extractState(result);
      if (!state) throw new Error('导入后没有收到有效存档。');
      applyState(state);
    } else { await restoreState(); }
    $('#action-text').value = '';
    showToast('存档已导入。');
    window.scrollTo({ top: 0, behavior: 'auto' });
  } catch (error) { await recoverAfterFailure(error); }
  finally { setBusy(false); $('#stream-status').hidden = true; }
});
$('#reload-config').addEventListener('click', () => { if (!configBusy) void loadConfig(); });
$('#config-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (configBusy || !configLoaded || !event.currentTarget.reportValidity()) return;
  const baseUrl = $('#base-url').value.trim();
  const model = $('#model').value.trim();
  // 模型名留空 = 关闭 AI 叙事，回到内置剧情模式（本站改动）
  let parsedURL;
  try { parsedURL = new URL(baseUrl); } catch { showToast('请填写有效的 API 基础地址。', true); return; }
  if (!['http:', 'https:'].includes(parsedURL.protocol) || parsedURL.username || parsedURL.password) { showToast('API 地址须使用 HTTP 或 HTTPS，且不能包含账户或密码。', true); return; }
  const body = { baseUrl, model, apiKey: $('#api-key').value.trim() };
  $('#api-key').value = '';
  configBusy = true;
  updateConfigControls();
  let saved = false;
  try {
    await requestJSON('/api/config', jsonOptions(body));
    saved = true;
  } catch { showToast('保存 AI 配置失败。请检查连接后重试；密钥输入已清空。', true); }
  finally { body.apiKey = ''; configBusy = false; updateConfigControls(); }
  if (saved) { await loadConfig(); showToast(configured ? 'AI 叙事已开启。' : '已切回内置剧情模式。'); }
});
window.addEventListener('pagehide', () => { activeRequestController?.abort(); });

updateActionHint();
renderMode();
setBusy(true);
void loadConfig();
void restoreState().catch(error => showToast(error.message || '无法连接游戏服务。', true)).finally(() => setBusy(false));
