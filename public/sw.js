self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      const decodedPayload = event.data.json();
      payload = decodedPayload && typeof decodedPayload === 'object' ? decodedPayload : {};
    } catch {
      payload = { body: event.data.text() };
    }
  }
  const options = {
    body: payload.body || 'You have an update about your token.',
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    tag: `opd-token-${payload.tokenNumber || payload.title || 'update'}`,
    silent: true,
    data: { url: payload.url || '/book' },
  };

  event.waitUntil(self.registration.showNotification(payload.title || 'Token update', options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let destination = new URL('/book', self.location.origin);
  try {
    const requestedUrl = new URL(event.notification.data?.url || '/book', self.location.origin);
    if (requestedUrl.origin === self.location.origin) destination = requestedUrl;
  } catch {
    // Keep the safe tracker destination.
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      const existingClient = clients.find((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      if (existingClient) {
        await existingClient.navigate(destination.href);
        return existingClient.focus();
      }
      return self.clients.openWindow(destination.href);
    })
  );
});
