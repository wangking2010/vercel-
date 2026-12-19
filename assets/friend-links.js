(() => {
  const $ = id => document.getElementById(id);
  const form = $('link-form'), editor = $('editor');
  let links = [], session = null, busy = false, editing = -1;
  function element(tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function render() {
    $('links').replaceChildren();
    $('status').textContent = links.length ? `共 ${links.length} 条链接` : '还没有分享链接。';
    $('retry').hidden = true;
    $('add').hidden = !session?.user;
    links.forEach((item, index) => {
      let url;
      try { url = item.url === '/games/cav2/index.html' ? new URL(item.url, location.origin) : new URL(item.url); } catch { return; }
      if (!['https:', 'http:'].includes(url.protocol)) return;
      const card = element('article'); card.className = 'card';
      const a = element('a', `${item.name || url.hostname} ↗`);
      Object.assign(a, { href: url.href, target: '_blank', rel: 'noopener noreferrer' });
      card.append(a, element('p', item.desc || ''));
      if (item.by) card.append(element('small', `由 ${item.by} 添加`));
      if (session?.admin) {
        const tools = element('div'); tools.className = 'tools';
        const edit = element('button', '修改'), remove = element('button', '删除');
        edit.type = remove.type = 'button';
        edit.className = remove.className = 'icon-btn';
        edit.onclick = () => open(index);
        remove.onclick = async () => {
          if (busy || !confirm(`确定删除「${item.name || url.hostname}」？`)) return;
          try { await save({ action: 'remove', index }); }
          catch (err) { $('status').textContent = err.message; }
        };
        tools.append(edit, remove); card.append(tools);
      }
      $('links').append(card);
    });
  }
  function open(index) {
    if (busy) return;
    editing = index;
    const item = links[index] || {};
    $('editor-title').textContent = index < 0 ? '添加友情链接' : '修改友情链接';
    $('form-status').textContent = '';
    for (const key of ['name', 'url', 'desc']) form.elements.namedItem(key).value = item[key] || '';
    editor.showModal();
  }
  async function save(payload) {
    busy = true; $('save').disabled = true;
    try {
      const data = await MB.api('/links', { method: 'POST', json: payload });
      links = data.links || []; render();
    } finally { busy = false; $('save').disabled = false; }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return;
    const data = Object.fromEntries(new FormData(form));
    try { await save({ ...data, action: editing < 0 ? 'add' : 'edit', index: editing }); editor.close(); }
    catch (err) { $('form-status').textContent = err.message; }
  });
  $('add').onclick = () => open(-1);
  $('cancel').onclick = () => editor.close();
  async function load() {
    $('retry').hidden = true; $('status').textContent = '正在加载…';
    try {
      const [data, current] = await Promise.all([MB.api('/links'), MB.session(true).catch(() => null)]);
      links = data.links || []; session = current; render();
    } catch (_) { $('status').textContent = '暂时无法读取共享链接，请稍后重试。'; $('retry').hidden = false; }
  }
  $('retry').onclick = load;
  load();
})();
