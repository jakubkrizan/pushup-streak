// Shows a notification when a friend posts a video to review. Runs in the background; nothing else lives here.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  // iPhones and Chrome both require that every push shows something
  e.waitUntil(self.registration.showNotification(d.title || 'One More', { body: d.body || 'A friend posted a video.', icon: '/icon-192.png', badge: '/icon-192.png', tag: d.tag || 'onemore', data: { url: d.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
