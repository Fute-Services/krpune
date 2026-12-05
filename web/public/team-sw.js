/*
 * Service worker for team alerts (web push). Registered by /team with the
 * scope "/team", so it controls only the team page: the kiosk's worker (sw.js,
 * scope "/") and its caches are untouched. It has no fetch handler. It only
 * shows pushes and opens the team page when one is tapped.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'KRC Pune', body: event.data ? event.data.text() : '' };
  }
  const critical = data.level === 'critical';
  const prefix = data.kind === 'resolved' ? 'Resolved: ' : critical ? 'URGENT: ' : '';
  event.waitUntil((async () => {
    await self.registration.showNotification(prefix + (data.title || 'KRC Pune alert'), {
      body: data.body || '',
      icon: '/icons/pwa-192.png',
      badge: '/icons/pwa-192.png',
      // One problem is one notification: an update replaces the old one.
      tag: data.tag || undefined,
      renotify: Boolean(data.tag),
      requireInteraction: critical,
      data: { url: data.url || '/team' },
    });
    // Tell an open team page to refresh its list.
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    pages.forEach((c) => c.postMessage({ type: 'team-push', id: data.id }));
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/team', self.location.origin).href;
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = pages.find((c) => new URL(c.url).pathname.startsWith('/team'));
    if (open) {
      await open.focus();
      open.postMessage({ type: 'team-push' });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
