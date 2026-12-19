// Only public, static shells. Never store personalized HTML, API responses or query URLs.
const CACHE = 'qwwq-shell-v1';
const paths = new Set(['/', '/index.html', '/home.html', '/welcome.html', '/games.html',
  '/assets/theme.css', '/assets/theme.js', '/assets/nav.js', '/assets/mb-auth.js', '/assets/guard.js',
  '/assets/cloud-config.js', '/assets/cloud.js', '/assets/home-modules.js', '/assets/fx.js']);
self.addEventListener('activate', event => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names.filter(k => k.startsWith('qwwq-shell-') && k !== CACHE).map(k => caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.search || !paths.has(url.pathname) ||
      req.headers.has('authorization') || req.headers.has('range') || req.cache === 'no-store') return;
  const navigation = req.mode === 'navigate';
  if (navigation !== !url.pathname.startsWith('/assets/')) return;
  const network = fetch(req);
  const write = network.then(res => {
    if (!res.ok || res.redirected || res.type !== 'basic' || /private|no-store/i.test(res.headers.get('cache-control') || '')) return;
    const type = res.headers.get('content-type') || '';
    if (!(navigation ? /text\/html/ : url.pathname.endsWith('.css') ? /text\/css/ : /javascript/).test(type)) return;
    const copy = res.clone();
    return caches.open(CACHE).then(cache => cache.put(req, copy));
  });
  event.waitUntil(write.catch(() => {}));
  event.respondWith((async () => {
    // Always prefer a successful live response. Never substitute a cached page on 401/403.
    try { return await network; }
    catch (error) {
      const saved = await caches.match(req, { cacheName: CACHE });
      if (saved) return saved;
      if (navigation) return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>椋羽小站</title><main style="margin:15vh auto;max-width:26em;font:18px/1.8 system-ui"><h1>椋羽小站</h1>网络暂时断开，当前页面还没有离线副本。<p><a href="/home.html">重试连接</a></p></main>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      throw error;
    }
  })());
});
