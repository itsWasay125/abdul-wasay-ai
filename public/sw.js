self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Abdul Wasay AI',
    body: 'New notification',
    url: '/',
    tag: 'aw-ai-alert',
    image: undefined,
    requireInteraction: false,
  };
  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch {
    if (event.data) payload.body = event.data.text();
  }

  const options = {
    body: payload.body,
    icon: '/aw-ai-logo-dark.svg',
    badge: '/aw-ai-logo-dark.svg',
    tag: payload.tag || 'aw-ai-alert',
    renotify: true,
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: [250, 120, 250, 120, 250],
    data: { url: payload.url || '/' },
    ...(payload.image ? { image: payload.image } : {}),
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      for (const client of clients) {
        if ('navigate' in client && targetUrl !== '/') {
          try {
            await client.navigate(targetUrl);
          } catch {
            // ignore navigation errors on cross-origin
          }
        }
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
