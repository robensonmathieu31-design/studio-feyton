// Offline support: keeps a copy of the app's own files so it opens without internet.
// Change VERSION whenever app files change, so phones download the new version.
const VERSION = 'sf-v5';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/editor.js', 'js/editor-timeline.js', 'js/editor-media.js', 'js/editor-settings.js', 'js/editor-export.js', 'js/ui.js', 'js/i18n.js', 'js/store.js', 'js/media.js', 'js/timeline.js', 'js/player.js', 'js/exporter.js', 'js/opfs-worker.js', 'js/audio-fill.js', 'js/schema.js',
  'js/lock.js', 'js/settings.js', 'js/version.js', 'js/zip.js', 'js/backup.js', 'js/settings-screen.js',
  'vendor/mediabunny.min.mjs', 'vendor/mediabunny-aac-encoder.min.mjs',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
];
self.addEventListener('install', (e) => {
  // cache: 'reload' = take the files from the server, never from the browser's HTTP cache,
  // so the offline copy is always one complete, matching version.
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates arrive), fall back to the saved copy when offline.
// cache: 'no-cache' = always ask the server whether the file changed (a tiny "not modified"
// answer when it did not), so a phone never mixes old and new app files after an update.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
