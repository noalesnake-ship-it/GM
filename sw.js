// Service worker : l'application fonctionne hors ligne (l'écran, pas les ordres) et se met à jour toute seule.
// Augmente VERSION à chaque modification des fichiers : les téléphones récupèrent la nouvelle version au prochain lancement.
const VERSION = 'gm-phone-1.1.0';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'lib/assistant.js', 'lib/proto.js', 'lib/sbstore.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return; // Firebase : toujours le réseau
  // réseau d'abord (pour recevoir les mises à jour), cache en secours hors ligne
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
