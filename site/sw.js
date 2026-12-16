// Network first, so a new version shows up right away; cache as offline fallback.
// Names start with 'yaddas-online-' so this app never touches the caches of the original app on the same domain.
const CACHE = 'yaddas-online-v16';
const CDN_CACHE = 'yaddas-online-cdn-v1';
const ASSETS = ['./', 'index.html', 'style.css', 'store.js', 'app.js', 'images.js', 'sync.js', 'ocr.js', 'questions.js', 'drafts.js', 'review.js', 'home.js', 'pack.js', 'friends.js', 'books.js', 'config.js', 'account.js', 'cloud.js', 'profile.js', 'social.js', 'feed.js', 'main.js', 'vendor/supabase.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-180.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('yaddas-online-') && k !== CACHE && k !== CDN_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // PDF and text-recognition libraries: versioned, never change, so keep them for offline use.
  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.open(CDN_CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) c.put(req, res.clone());
      return res;
    }))));
    return;
  }
  // Only our own files; GitHub API calls go straight to the network.
  if (url.origin !== location.origin) return;
  // no-cache: always ask GitHub Pages whether the file changed (it would otherwise be reused for 10 minutes).
  e.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
