/* ==========================================================================
   ChatHive Service Worker
   - Network-First Online / Cache Fallback Offline (PWA Installable)
   - Web Push Notification Listener (Messages, Videos, Files & Calls)
   - Notification Click Deep-Linking & Action Buttons
   ========================================================================== */

const CACHE_NAME = 'chathive-shell-v5.0.0';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './css/tokens.css',
  './css/style.css',
  './js/peerjs.min.js',
  './js/firebase-config.js',
  './js/p2p-mesh.js',
  './js/push-client.js',
  './js/auth.js',
  './js/friends.js',
  './js/chat.js',
  './js/file-transfer.js',
  './js/webrtc-call.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then(
          (res) => res || (request.mode === 'navigate' ? caches.match('./index.html') : undefined)
        )
      )
  );
});

/* ==========================================================================
   Web Push Event Handler (Runs even when browser tab/app is closed)
   ========================================================================== */

self.addEventListener('push', (event) => {
  let data = {
    type: 'message',
    title: 'ChatHive',
    body: 'নতুন নোটিফিকেশন এসেছে'
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  const isCall = data.type === 'call';
  const tag = isCall
    ? `chathive-call-${data.callId || 'incoming'}`
    : `chathive-chat-${data.chatId || data.senderId || 'general'}`;

  const options = {
    body: data.body || 'নতুন মেসেজ',
    icon: './assets/icon-192.png',
    badge: './assets/icon-192.png',
    tag,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [400, 180, 400, 180, 400] : [180, 80, 180],
    data,
    actions: isCall
      ? [
          { action: 'accept', title: 'Accept Call' },
          { action: 'decline', title: 'Decline' }
        ]
      : [{ action: 'open', title: 'দেখুন' }]
  };

  if (data.image) {
    options.image = data.image;
  }

  event.waitUntil(self.registration.showNotification(data.title || 'ChatHive', options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action || 'open';

  const targetParams = new URLSearchParams();
  if (data.chatId) targetParams.set('chatId', data.chatId);
  if (data.senderId) targetParams.set('peerId', data.senderId);
  if (data.callId) targetParams.set('callId', data.callId);
  if (action) targetParams.set('action', action);

  const targetUrl = `./index.html${targetParams.toString() ? `?${targetParams.toString()}` : ''}`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'NOTIFICATION_ACTION', action, data });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
