// Service worker de Partidos Kanbe: avisos push de partidos abiertos.
// No hace caché offline: solo muestra la notificación y abre el partido.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = data.title || '🎾 Partido abierto en Kanbe';
  const options = {
    body: data.body || 'Hay un partido abierto para ti.',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'partido',
    data: { url: data.url || '/partidos' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/partidos';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if ('focus' in c) { c.navigate(url); return c.focus(); }
      }
      return self.clients.openWindow(url);
    }),
  );
});
