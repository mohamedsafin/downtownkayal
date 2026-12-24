// Service worker: shows push notifications (new orders for the shop, order updates for customers).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { body: e.data?.text() }; }
  // tell open pages too (they can react, and it lets us check delivery end to end)
  self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'push', title: d.title, tag: d.tag })));
  e.waitUntil(self.registration.showNotification(d.title || 'Down Town', {
    body: d.body || '',
    icon: '/img/icon-192.png',
    tag: d.tag,
    renotify: !!d.tag,
    requireInteraction: !!d.sticky, // new orders stay on screen until someone looks
    vibrate: d.sticky ? [300, 120, 300, 120, 600] : [200, 100, 200],
    data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = wins.find((w) => w.url.split('#')[0] === url) || wins.find((w) => new URL(w.url).pathname === new URL(url).pathname);
    if (same) { await same.focus(); if (same.url !== url && 'navigate' in same) return same.navigate(url); return; }
    return self.clients.openWindow(url);
  })());
});
