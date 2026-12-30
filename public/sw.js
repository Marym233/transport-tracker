// Lets the app open without internet. It keeps a copy of the page itself, but
// never of any times: an old time that looks live is worse than none.
const CACHE = 'app-2';
const FILES = ['/', '/app.js', '/common.js', '/stops.js', '/style.css', '/icon.svg', '/manifest.webmanifest'];
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { pathname, origin } = new URL(event.request.url);
  if (event.request.method !== 'GET' || origin !== self.location.origin || !FILES.includes(pathname)) return;
  event.respondWith(newestCopy(event, pathname));
});

// The newest version if the network answers in time, otherwise the saved one.
async function newestCopy(event, pathname) {
  const cache = await caches.open(CACHE);
  const fromNetwork = fetch(event.request).then(async (response) => {
    if (!response.ok) throw new Error(`Status ${response.status}`);
    await cache.put(pathname, response.clone());
    return response;
  });
  event.waitUntil(fromNetwork.catch(() => {}));
  const slow = new Promise((_, reject) => { setTimeout(() => reject(new Error('Too slow')), PATIENCE_MS); });
  try {
    return await Promise.race([fromNetwork, slow]);
  } catch {
    return (await cache.match(pathname)) ?? fromNetwork;
  }
}
