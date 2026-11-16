const SHELL_CACHE = 'neertrace-shell-v2';
const DB_NAME = 'neertrace-offline-db';
const DB_VERSION = 1;
const STORE_WATER_POINTS = 'water_points';
const STORE_API_CACHE = 'api_cache';
const STORE_PENDING_REPORTS = 'pending_reports';

const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
];

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_WATER_POINTS)) {
        const wpStore = db.createObjectStore(STORE_WATER_POINTS, { keyPath: 'id' });
        wpStore.createIndex('by_ward', 'ward', { unique: false });
        wpStore.createIndex('by_status', 'effectiveStatus', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_API_CACHE)) {
        db.createObjectStore(STORE_API_CACHE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING_REPORTS)) {
        const pendingStore = db.createObjectStore(STORE_PENDING_REPORTS, { keyPath: 'localId' });
        pendingStore.createIndex('by_status', 'syncStatus', { unique: false });
        pendingStore.createIndex('by_created', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll(storeName) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, value) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName, key) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function cacheWaterPointsInIdb(waterPoints) {
  if (!Array.isArray(waterPoints) || waterPoints.length === 0) return;
  const db = await openOfflineDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_WATER_POINTS, STORE_API_CACHE], 'readwrite');
    const wpStore = tx.objectStore(STORE_WATER_POINTS);
    const existingClearReq = wpStore.clear();
    existingClearReq.onsuccess = () => {
      for (const wp of waterPoints) {
        if (wp && wp.id) wpStore.put(wp);
      }
    };
    tx.objectStore(STORE_API_CACHE).put({
      key: 'water_points_snapshot',
      waterPoints,
      cachedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function cacheJsonSnapshot(key, data) {
  await idbPut(STORE_API_CACHE, {
    key,
    data,
    cachedAt: new Date().toISOString(),
  });
}

async function persistApiResponseToIdb(url, jsonData) {
  const pathname = url.pathname;
  if (pathname === '/api/v1/water-points' && Array.isArray(jsonData?.waterPoints)) {
    // Only overwrite full store when unfiltered or broad query returns full list
    const statusParam = url.searchParams.get('status');
    const qParam = url.searchParams.get('q');
    const wardParam = url.searchParams.get('ward');
    if ((!statusParam || statusParam === 'ALL') && !qParam && (!wardParam || wardParam === 'ALL')) {
      await cacheWaterPointsInIdb(jsonData.waterPoints);
    }
    return;
  }
  if (pathname.startsWith('/api/v1/water-points/') && jsonData?.waterPoint?.id) {
    await idbPut(STORE_WATER_POINTS, jsonData.waterPoint);
    await cacheJsonSnapshot(`water_point_detail:${jsonData.waterPoint.id}`, jsonData);
    return;
  }
  if (pathname === '/api/v1/incidents' && Array.isArray(jsonData?.incidents)) {
    await cacheJsonSnapshot('incidents_snapshot', jsonData);
    return;
  }
  if (pathname === '/api/v1/analytics/overview' && jsonData?.totals) {
    await cacheJsonSnapshot('overview_snapshot', jsonData);
    return;
  }
  if (pathname === '/api/v1/maintenance' && Array.isArray(jsonData?.jobs)) {
    await cacheJsonSnapshot('maintenance_snapshot', jsonData);
  }
}

async function buildOfflineApiResponse(url) {
  const pathname = url.pathname;

  if (pathname === '/api/v1/water-points') {
    const snapshot = await idbGet(STORE_API_CACHE, 'water_points_snapshot');
    let rows = (snapshot && Array.isArray(snapshot.waterPoints) ? snapshot.waterPoints : null) || (await idbGetAll(STORE_WATER_POINTS));
    if (!rows || rows.length === 0) return null;

    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const status = String(url.searchParams.get('status') || 'ALL');
    const verification = String(url.searchParams.get('verification') || 'ALL');
    const ward = String(url.searchParams.get('ward') || 'ALL');
    const page = Math.max(1, Number(url.searchParams.get('page') || 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));

    if (q) {
      rows = rows.filter(
        (w) =>
          String(w.name || '').toLowerCase().includes(q) ||
          String(w.address || '').toLowerCase().includes(q) ||
          String(w.ward || '').toLowerCase().includes(q) ||
          String(w.code || '').toLowerCase().includes(q)
      );
    }
    if (status !== 'ALL') rows = rows.filter((w) => w.effectiveStatus === status);
    if (verification !== 'ALL') rows = rows.filter((w) => w.verificationStatus === verification);
    if (ward !== 'ALL') rows = rows.filter((w) => w.ward === ward);

    const total = rows.length;
    const offset = (page - 1) * limit;
    const paginated = rows.slice(offset, offset + limit);
    const cachedAt = snapshot?.cachedAt || new Date().toISOString();

    return new Response(
      JSON.stringify({
        waterPoints: paginated,
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        offlineCache: true,
        cachedAt,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Neertrace-Offline-Cache': 'indexeddb',
          'X-Neertrace-Cached-At': cachedAt,
        },
      }
    );
  }

  if (pathname.startsWith('/api/v1/water-points/')) {
    const wpId = pathname.split('/').pop();
    const detailSnap = await idbGet(STORE_API_CACHE, `water_point_detail:${wpId}`);
    if (detailSnap?.data) {
      return new Response(JSON.stringify({ ...detailSnap.data, offlineCache: true, cachedAt: detailSnap.cachedAt }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Neertrace-Offline-Cache': 'indexeddb',
          'X-Neertrace-Cached-At': detailSnap.cachedAt,
        },
      });
    }
    const wp = await idbGet(STORE_WATER_POINTS, wpId);
    if (wp) {
      const cachedAt = wp.updatedAt || new Date().toISOString();
      return new Response(
        JSON.stringify({
          waterPoint: wp,
          assessment: {
            score: wp.reliabilityScore,
            confidencePct: wp.confidencePct,
            confidenceLabel: wp.confidenceLabel,
            formulaVersion: 'NRIE-Score-1.0',
            factors: [],
            reasons: ['Served from IndexedDB offline cache while disconnected.'],
            staleWarning: 'Offline cached snapshot — verification freshness may have changed.',
          },
          reports: [],
          incidents: [],
          verifications: [],
          telemetry: [],
          alternatives: [],
          offlineCache: true,
          cachedAt,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Neertrace-Offline-Cache': 'indexeddb',
            'X-Neertrace-Cached-At': cachedAt,
          },
        }
      );
    }
    return null;
  }

  if (pathname === '/api/v1/health') {
    return new Response(JSON.stringify({ status: 'OFFLINE', offlineCache: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'X-Neertrace-Offline-Cache': 'indexeddb',
      },
    });
  }

  if (pathname === '/api/v1/notifications') {
    return new Response(JSON.stringify({ notifications: [], offlineCache: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'X-Neertrace-Offline-Cache': 'indexeddb',
      },
    });
  }

  const snapshotKeys = {
    '/api/v1/incidents': 'incidents_snapshot',
    '/api/v1/analytics/overview': 'overview_snapshot',
    '/api/v1/maintenance': 'maintenance_snapshot',
  };
  const snapKey = snapshotKeys[pathname];
  if (snapKey) {
    const snap = await idbGet(STORE_API_CACHE, snapKey);
    if (snap?.data) {
      return new Response(JSON.stringify({ ...snap.data, offlineCache: true, cachedAt: snap.cachedAt }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Neertrace-Offline-Cache': 'indexeddb',
          'X-Neertrace-Cached-At': snap.cachedAt,
        },
      });
    }
  }
  return null;
}

let activeSyncPromise = null;

async function syncPendingQueueFromIdb(authToken) {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async () => {
    const pending = await idbGetAll(STORE_PENDING_REPORTS);
    pending.sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));

    let synced = 0;
    let remaining = 0;
    let lastError = null;
    const syncedIds = [];

    for (const item of pending) {
      const headers = { 'Content-Type': 'application/json' };
      const tokenToUse = authToken || item.authToken || null;
      if (tokenToUse) {
        headers.Authorization = `Bearer ${tokenToUse}`;
      }

      try {
        const res = await fetch(item.endpoint, {
          method: item.method || 'POST',
          headers,
          body: JSON.stringify(item.payload),
        });

        if (res.ok) {
          await idbDelete(STORE_PENDING_REPORTS, item.localId);
          synced++;
          syncedIds.push(item.localId);
        } else {
          let errText = `Server returned HTTP ${res.status}`;
          try {
            const parsed = await res.json();
            if (parsed?.error) errText = String(parsed.error);
          } catch {
            // ignore
          }
          lastError = errText;
          remaining++;
          await idbPut(STORE_PENDING_REPORTS, {
            ...item,
            syncStatus: 'FAILED',
            attempts: Number(item.attempts || 0) + 1,
            lastError: errText,
          });
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network unavailable';
        remaining++;
        await idbPut(STORE_PENDING_REPORTS, {
          ...item,
          syncStatus: 'PENDING',
          attempts: Number(item.attempts || 0) + 1,
          lastError,
        });
      }
    }

    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({
        type: 'OFFLINE_QUEUE_SYNCED',
        synced,
        remaining,
        syncedIds,
        lastError,
      });
    }

    return { synced, remaining, syncedIds, lastError };
  })().finally(() => {
    activeSyncPromise = null;
  });

  return activeSyncPromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        await openOfflineDb();
        const cache = await caches.open(SHELL_CACHE);
        await Promise.all(
          SHELL_ASSETS.map((asset) => cache.add(asset).catch(() => undefined))
        );
      } catch {
        // Non-fatal in dev mode
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await openOfflineDb();
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/ws') return;

  // API read-through with IndexedDB caching
  if (
    url.pathname === '/api/v1/water-points' ||
    url.pathname.startsWith('/api/v1/water-points/') ||
    url.pathname === '/api/v1/incidents' ||
    url.pathname === '/api/v1/analytics/overview' ||
    url.pathname === '/api/v1/maintenance' ||
    url.pathname === '/api/v1/health' ||
    url.pathname === '/api/v1/notifications'
  ) {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(req);
          if (networkRes.ok) {
            const clone = networkRes.clone();
            event.waitUntil(
              clone
                .json()
                .then((jsonData) => persistApiResponseToIdb(url, jsonData))
                .catch(() => undefined)
            );
          }
          return networkRes;
        } catch {
          const cachedRes = await buildOfflineApiResponse(url);
          if (cachedRes) return cachedRes;
          return new Response(
            JSON.stringify({
              error: 'Connectivity lost and no cached snapshot is stored in IndexedDB yet.',
              offlineCache: false,
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }
      })()
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) return;

  // App shell navigations & static assets: network-first, CacheStorage fallback when offline
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const networkRes = await fetch(req);
        if (networkRes && networkRes.ok && networkRes.type === 'basic') {
          cache.put(req, networkRes.clone()).catch(() => undefined);
          return networkRes;
        }
        // In Vite dev mode, browser revalidation can yield 304; ensure CacheStorage has a 200 copy for offline reloads
        if (networkRes && networkRes.status === 304) {
          const existing = await cache.match(req, { ignoreVary: true });
          if (!existing) {
            fetch(req.url, { cache: 'reload', credentials: 'same-origin' })
              .then((fresh) => {
                if (fresh && fresh.ok && fresh.type === 'basic') {
                  return cache.put(req, fresh);
                }
              })
              .catch(() => undefined);
          }
          return networkRes;
        }
        return networkRes;
      } catch {
        const match = await cache.match(req, { ignoreVary: true });
        if (match) return match;
        if (req.mode === 'navigate') {
          const shell = await cache.match('/', { ignoreVary: true });
          if (shell) return shell;
        }
        return new Response('Offline — asset unavailable in cache.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
    })()
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'neertrace-sync-pending') {
    event.waitUntil(syncPendingQueueFromIdb(null));
  }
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
  if (!data) return;

  if (data.type === 'TRIGGER_PROXIMITY_PUSH') {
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
    return;
  }

  if (data.type === 'SYNC_PENDING_QUEUE') {
    event.waitUntil(
      syncPendingQueueFromIdb(data.authToken || null).then((result) => {
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage(result);
        }
      })
    );
  }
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
