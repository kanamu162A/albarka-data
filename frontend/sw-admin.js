/* Albarka Data - admin service worker (background push) */
const SW_VERSION = 'admin-push-v3';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Real push from the server (works when the dashboard is closed)
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { title: 'Albarka Admin', body: event.data ? event.data.text() : '' }; }
  const title = d.title || 'Albarka Admin';
  const opts = {
    body: d.body || 'New request waiting.',
    icon: d.icon || '/favicon.ico',
    badge: d.badge || '/favicon.ico',
    tag: d.tag || ('albarka-' + Date.now()),
    renotify: true,
    silent: false,                 // ask the phone to play its notification sound
    requireInteraction: true,
    vibrate: [200, 100, 200, 100, 400],
    data: { url: d.url || '/admin.html', ...(d.data || {}) },
    actions: [{ action: 'open', title: 'Open' }]
  };
  event.waitUntil((async () => {
    await self.registration.showNotification(title, opts);
    // if the dashboard is open in the background, let it play the alert tone too
    const cs = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    cs.forEach(c => { try { c.postMessage({ type: 'push-received', data: opts.data }); } catch (_) {} });
  })());
});

// Tap on notification -> focus open dashboard or open it
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/admin.html';
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.includes('/admin')) { await c.focus(); try { c.postMessage({ type: 'notif-click', data: event.notification.data }); } catch (_) {} return; }
    }
    await clients.openWindow(url);
  })());
});

// Browser rotated the subscription -> page re-subscribes on next open
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(self.clients.matchAll({ includeUncontrolled: true }).then(cs => cs.forEach(c => c.postMessage({ type: 'resubscribe' }))));
});

// Local notifications triggered by the open page (kept from before)
self.addEventListener('message', (event) => {
  const m = event.data || {};
  if (m.type === 'admin-notify' && m.payload) {
    const p = m.payload;
    event.waitUntil(self.registration.showNotification(p.title, {
      body: p.body, tag: p.tag, icon: '/favicon.ico', requireInteraction: !!p.requireInteraction, data: p.data || { url: '/admin.html' }
    }));
  }
});