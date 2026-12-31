// The offline copy of the app, and the notifications of requests that wait. A module worker: it shares the app's modules.
import { kvGet, kvSet } from './core.js';
import { t } from './i18n.js?v=16';
import { shown } from './text.js';
import { renewPush, tellPush } from './push.js';

const CACHE = 'vault-shell-v19';
const SHELL = [
  '/',
  '/index.html',
  '/app.js?v=16',
  '/auth.js',
  '/push.js',
  '/qr-read.js',
  '/store.js',
  '/text.js',
  '/config.js',
  '/version.js',
  '/core.js',
  '/protocol/labels.js',
  '/protocol/b64u.js',
  '/protocol/envelope.js',
  '/protocol/code.js',
  '/protocol/spake2.js',
  '/protocol/unlock.js',
  '/ui.js?v=16',
  '/i18n.js?v=16',
  '/icons.js',
  '/fonts/inter.woff2',
  '/fonts/space-grotesk.woff2',
  '/fonts/jetbrains-mono.woff2',
  '/assets/vault-icon.svg',
  '/assets/cosmic-mark-small.svg',
  '/style.css?v=16',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/favicon-192.png',
  '/favicon.ico',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // The relay is network-only: never cached.
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html').then((r) => r || caches.match('/')))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

// ---------- notifications ----------
// A push says only that a request waits and on which computer: never a command, a key or a site.
self.addEventListener('push', (event) => {
  let data = null;
  try { data = event.data.json(); } catch { /* still shown: a push must show something */ }
  const from = data && typeof data.pair === 'string' ? data.pair : '', said = data && typeof data.computer === 'string' ? data.computer : '';
  event.waitUntil((async () => {
    // The name this phone keeps for that computer, and one notification for each computer.
    let pair; try { pair = ((await kvGet('pairs')) || []).find((p) => p.pairId === from); } catch { /* the name it says */ }
    const computer = shown(((pair && pair.name) || said || 'Vault').slice(0, 60));
    await self.registration.showNotification('Vault', { body: t(data && data.ended === true ? 'pushEnded' : 'pushWaits', computer), tag: 'vault-' + (from || computer), renotify: true, icon: '/icon-192.png' });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const client = open[0];
    if (!client) return self.clients.openWindow('/');
    client.postMessage({ type: 'open-list' });
    return client.focus();
  }));
});

// The browser replaced the subscription: every computer is told the new one. The app does the same when it opens.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const held = await kvGet('push');
    if (!held || !held.endpoint) return;
    const next = await renewPush(self.registration, held);
    await kvSet({ push: next });
    for (const pair of (await kvGet('pairs')) || []) await tellPush(pair, next);
  })());
});
