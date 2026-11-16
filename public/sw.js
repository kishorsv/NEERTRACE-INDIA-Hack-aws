self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'NEERTRACE INDIA · High-Urgency Water Failure Nearby',
    body: 'A reported High-Urgency drinking-water failure is within 500m of your location.',
    waterPointId: null,
    incidentId: null,
    severity: 'HIGH',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.incidentId ? `neertrace-proximity-${payload.incidentId}` : 'neertrace-proximity',
      renotify: true,
      requireInteraction: payload.severity === 'CRITICAL',
      data: {
        waterPointId: payload.waterPointId,
        incidentId: payload.incidentId,
      },
    })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'TRIGGER_PROXIMITY_PUSH') return;

  const { title, body, waterPointId, incidentId, severity } = data.payload || {};
  if (!title) return;

  event.waitUntil(
    self.registration.showNotification(title, {
      body: body || '',
      tag: incidentId ? `neertrace-proximity-${incidentId}` : 'neertrace-proximity',
      renotify: true,
      requireInteraction: severity === 'CRITICAL',
      data: {
        waterPointId: waterPointId || null,
        incidentId: incidentId || null,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const waterPointId = event.notification?.data?.waterPointId || null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'FOCUS_WATER_POINT',
            waterPointId,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        const targetUrl = waterPointId
          ? `/?autostart=1&focusWp=${encodeURIComponent(waterPointId)}`
          : '/?autostart=1';
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
