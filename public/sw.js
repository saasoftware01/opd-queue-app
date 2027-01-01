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
  const notificationConfig = payload.options && typeof payload.options === 'object'
    ? payload.options
    : {};
  const locale = payload.lang === 'hi' ? 'hi' : 'en';
  const actions = Array.isArray(notificationConfig.actions)
    ? notificationConfig.actions
      .filter((action) => action && typeof action.action === 'string' && typeof action.title === 'string')
      .map((action) => ({ action: action.action, title: action.title }))
    : [];
  const requestedUrl = payload.data && typeof payload.data.url === 'string'
    ? payload.data.url
    : payload.url;
  const options = {
    body: payload.body || (locale === 'hi'
      ? 'आपके टोकन के बारे में नया अपडेट है।'
      : 'You have an update about your token.'),
    lang: locale === 'hi' ? 'hi-IN' : 'en-IN',
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    tag: notificationConfig.tag || `mediqueue-token-${payload.bookingId || payload.tokenNumber || 'update'}`,
    renotify: notificationConfig.renotify === true,
    requireInteraction: notificationConfig.requireInteraction === true,
    silent: notificationConfig.silent === true,
    vibrate: Array.isArray(notificationConfig.vibrate) ? notificationConfig.vibrate : [],
    actions,
    data: { url: requestedUrl || '/book' },
  };

  const fallbackTitle = locale === 'hi' ? 'टोकन का अपडेट' : 'Token update';
  event.waitUntil(self.registration.showNotification(payload.title || fallbackTitle, options));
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
