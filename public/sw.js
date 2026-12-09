// Service Worker oficial de EduAsist: Instalabilidad PWA (App Shell + Fetch) y Notificaciones Web Push en Tiempo Real

const CACHE_NAME = 'eduasist-pwa-v4';
const APP_SHELL_ASSETS = [
  '/',
  '/theme-init.js',
  '/manifest.webmanifest',
  '/manifest.webmanifest?v=eduasist',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(APP_SHELL_ASSETS.map((asset) => cache.add(asset)))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Estrategia Network-First segura para instalabilidad PWA en Android/Chrome sin interferir con /api/* ni HMR
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (
    url.pathname.startsWith('/@vite') ||
    url.pathname.startsWith('/@react-refresh') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/')
  ) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone).catch(() => {});
          });
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallbackRoot = await caches.match('/');
          if (fallbackRoot) return fallbackRoot;
        }
        return new Response('Sin conexión', {
          status: 503,
          statusText: 'Offline',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
  );
});

function normalizeNotificationTimestamp(rawTimestamp, fallbackDataTimestamp) {
  const candidate = rawTimestamp !== undefined && rawTimestamp !== null
    ? rawTimestamp
    : fallbackDataTimestamp;

  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
    return candidate < 1e12 ? Math.trunc(candidate * 1000) : Math.trunc(candidate);
  }

  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (trimmed) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        return numeric < 1e12 ? Math.trunc(numeric * 1000) : Math.trunc(numeric);
      }
      const parsedMs = Date.parse(trimmed);
      if (Number.isFinite(parsedMs) && parsedMs > 0) {
        return Math.trunc(parsedMs);
      }
    }
  }

  return Date.now();
}

self.addEventListener('push', (event) => {
  let payload = {
    title: 'EduAsist • Asistencia Escolar',
    body: 'Se ha registrado una nueva actualización de asistencia.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'eduasist-asistencia',
    renotify: true,
    requireInteraction: false,
    timestamp: Date.now(),
    data: {
      url: '/#portal-representante',
    },
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...parsed,
        data: {
          ...payload.data,
          ...(parsed.data || {}),
        },
      };
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  const notificationTimestamp = normalizeNotificationTimestamp(
    payload.timestamp,
    (payload.data && (payload.data.timestamp ?? payload.data.sentAt)) || null
  );
  const notificationData = {
    ...(payload.data || {}),
    timestamp: notificationTimestamp,
  };

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: payload.icon || '/pwa-192x192.png',
        badge: payload.badge || '/pwa-192x192.png',
        tag: payload.tag || 'eduasist-asistencia',
        renotify: Boolean(payload.renotify),
        requireInteraction: Boolean(payload.requireInteraction),
        timestamp: notificationTimestamp,
        data: notificationData,
      }),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((windowClients) => {
          for (const client of windowClients) {
            client.postMessage({
              type: 'EDUASIST_PUSH_RECEIVED',
              data: notificationData,
            });
          }
        })
        .catch(() => {}),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl =
    (event.notification.data && event.notification.data.url) || '/#portal-representante';
  const fallbackUrl = new URL('/#portal-representante', self.location.origin).href;
  let targetUrl = fallbackUrl;
  try {
    const parsedTarget = new URL(String(rawUrl), self.location.origin);
    if (
      parsedTarget.origin === self.location.origin &&
      (parsedTarget.protocol === 'http:' || parsedTarget.protocol === 'https:')
    ) {
      targetUrl = parsedTarget.href;
    }
  } catch {
    targetUrl = fallbackUrl;
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if ('focus' in client) {
            return client.focus().then((focused) => {
              if (focused && typeof focused.postMessage === 'function') {
                focused.postMessage({
                  type: 'EDUASIST_OPEN_REPRESENTANTE_PORTAL',
                  url: targetUrl,
                  data: event.notification.data || {},
                });
              }
              if (focused && 'navigate' in focused && typeof focused.navigate === 'function') {
                try {
                  const currentPath = new URL(focused.url).pathname;
                  const targetPath = new URL(targetUrl).pathname;
                  if (currentPath !== targetPath) {
                    return focused.navigate(targetUrl).catch(() => focused);
                  }
                } catch {
                  // Ignorar si no se puede parsear la URL del cliente
                }
              }
              return focused;
            });
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
  );
});

const SW_PUSH_DB_NAME = 'eduasist-sw-db';
const SW_PUSH_STORE_NAME = 'push_meta';

function openSwPushDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(SW_PUSH_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SW_PUSH_STORE_NAME)) {
        db.createObjectStore(SW_PUSH_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

async function readSwPushMeta(key) {
  try {
    const db = await openSwPushDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(SW_PUSH_STORE_NAME, 'readonly');
      const store = tx.objectStore(SW_PUSH_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    return null;
  }
}

async function writeSwPushMeta(key, value) {
  try {
    const db = await openSwPushDb();
    await new Promise((resolve) => {
      const tx = db.transaction(SW_PUSH_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SW_PUSH_STORE_NAME);
      if (value === null || value === undefined) {
        store.delete(key);
      } else {
        store.put(value, key);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignorar si IndexedDB no está disponible
  }
}

async function notifyWindowClientsPushChanged(detail) {
  try {
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of windowClients) {
      client.postMessage({
        type: 'EDUASIST_PUSH_SUBSCRIPTION_CHANGED',
        ...detail,
      });
    }
  } catch {
    // Ignorar errores al notificar ventanas
  }
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'EDUASIST_SYNC_SW_SUB_META' && data.subscription?.endpoint) {
    event.waitUntil(
      Promise.all([
        writeSwPushMeta('last_sub', {
          endpoint: data.subscription.endpoint,
          keys: data.subscription.keys || null,
          updatedAt: Date.now(),
        }),
        writeSwPushMeta('pending_rotation', null),
      ])
    );
  } else if (data.type === 'EDUASIST_CLEAR_SW_SUB_META') {
    event.waitUntil(
      Promise.all([
        writeSwPushMeta('last_sub', null),
        writeSwPushMeta('pending_rotation', null),
      ])
    );
  }
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      let synced = false;
      let nextEndpoint = null;

      let oldSubSnapshot = null;
      try {
        const oldSub = event.oldSubscription;
        let oldJson = oldSub && typeof oldSub.toJSON === 'function' ? oldSub.toJSON() : null;
        if (!oldJson?.endpoint || !oldJson?.keys?.p256dh || !oldJson?.keys?.auth) {
          const cachedOld = await readSwPushMeta('last_sub');
          if (cachedOld?.endpoint && cachedOld?.keys?.p256dh && cachedOld?.keys?.auth) {
            oldJson = cachedOld;
          }
        }
        if (oldJson?.endpoint) {
          oldSubSnapshot = {
            endpoint: oldJson.endpoint,
            keys:
              oldJson.keys?.p256dh && oldJson.keys?.auth
                ? { p256dh: oldJson.keys.p256dh, auth: oldJson.keys.auth }
                : null,
          };
        }

        let newSub = event.newSubscription;
        if (!newSub) {
          let applicationServerKey =
            oldSub && oldSub.options && oldSub.options.applicationServerKey
              ? oldSub.options.applicationServerKey
              : null;

          if (!applicationServerKey) {
            const res = await fetch('/api/push/vapid-public-key');
            if (!res.ok) {
              await writeSwPushMeta('pending_rotation', {
                endpoint: null,
                oldEndpoint: oldSubSnapshot?.endpoint || null,
                oldKeys: oldSubSnapshot?.keys || null,
                at: Date.now(),
              });
              await notifyWindowClientsPushChanged({ synced: false, endpoint: null });
              return;
            }
            const { publicKey } = await res.json();
            if (!publicKey) {
              await writeSwPushMeta('pending_rotation', {
                endpoint: null,
                oldEndpoint: oldSubSnapshot?.endpoint || null,
                oldKeys: oldSubSnapshot?.keys || null,
                at: Date.now(),
              });
              await notifyWindowClientsPushChanged({ synced: false, endpoint: null });
              return;
            }

            const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
            const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
            const rawData = self.atob(base64);
            const keyBytes = new Uint8Array(rawData.length);
            for (let i = 0; i < rawData.length; ++i) {
              keyBytes[i] = rawData.charCodeAt(i);
            }
            applicationServerKey = keyBytes;
          }

          newSub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          });
        }

        const subJson = newSub.toJSON();
        if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
          await writeSwPushMeta('pending_rotation', {
            endpoint: null,
            oldEndpoint: oldSubSnapshot?.endpoint || null,
            oldKeys: oldSubSnapshot?.keys || null,
            at: Date.now(),
          });
          await notifyWindowClientsPushChanged({ synced: false, endpoint: null });
          return;
        }

        const newSubscriptionPayload = {
          endpoint: subJson.endpoint,
          keys: {
            p256dh: subJson.keys.p256dh,
            auth: subJson.keys.auth,
          },
        };
        nextEndpoint = newSubscriptionPayload.endpoint;

        await writeSwPushMeta('last_sub', {
          ...newSubscriptionPayload,
          updatedAt: Date.now(),
        });

        // 1. Intentar rotación criptográfica segura usando las llaves previas (funciona aun si la cookie JWT expiró)
        if (oldSubSnapshot?.endpoint && oldSubSnapshot.keys?.p256dh && oldSubSnapshot.keys?.auth) {
          const rotateRes = await fetch('/api/push/rotate', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'EduAsist-SW',
            },
            body: JSON.stringify({
              oldEndpoint: oldSubSnapshot.endpoint,
              oldKeys: oldSubSnapshot.keys,
              newSubscription: newSubscriptionPayload,
            }),
          });
          if (rotateRes.ok) {
            synced = true;
          }
        }

        // 2. Respaldo con sesión activa si oldSubscription fue null o no coincidió
        if (!synced) {
          const subRes = await fetch('/api/push/subscribe', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'EduAsist-SW',
            },
            body: JSON.stringify(newSubscriptionPayload),
          });
          if (subRes.ok) {
            synced = true;
          }
        }
      } catch {
        synced = false;
      }

      if (synced) {
        await writeSwPushMeta('pending_rotation', null);
      } else {
        await writeSwPushMeta('pending_rotation', {
          endpoint: nextEndpoint,
          oldEndpoint: oldSubSnapshot?.endpoint || null,
          oldKeys: oldSubSnapshot?.keys || null,
          at: Date.now(),
        });
      }

      await notifyWindowClientsPushChanged({
        synced,
        endpoint: nextEndpoint,
      });
    })()
  );
});
