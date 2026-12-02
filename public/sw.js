// オフラインでも、最後に読んだ工程表を出す（読むだけ）。画面はいつも新しいものを先に取りに行く。
const CACHE = 'idea-flow-v2';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/mcp/')) return;
  // 画面と工程（/api/plan・/api/repos）は、つながれば新しいものを、つながらなければ最後のもの
  if (u.pathname.startsWith('/api/') && !['/api/plan', '/api/repos'].includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then((k) => k.put(e.request.url, c)); }
    return r;
  }).catch(() => caches.match(e.request.url).then((r) => {
    if (!r) return caches.match('/');
    // つながらないときの最後のもの：画面が「最後に読んだもの」と分かるよう印を付ける
    if (!u.pathname.startsWith('/api/')) return r;
    const h = new Headers(r.headers); h.set('x-idea-flow-cache', '1');
    return r.blob().then((b) => new Response(b, { status: r.status, headers: h }));
  })));
});
