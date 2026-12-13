// The Merry Little Ledger service worker.
// Privacy rule: never cache API responses, pages with personal data, or files
// from Supabase. Only static build assets and the offline page are cached, so a
// lost or shared phone does not hold relationship data in the SW cache.
const VERSION = 'v1'
const STATIC_CACHE = `slh-static-${VERSION}`
const OFFLINE_URL = '/offline'
const PRECACHE = [OFFLINE_URL, '/icons/icon-192.png', '/icons/icon-512.png']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return // Supabase, etc.: straight to network
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return

  // Immutable build assets: cache-first.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(STATIC_CACHE).then((c) => c.put(req, copy)) }
        return res
      })),
    )
    return
  }

  // Pages: network only, with an offline fallback (never cached).
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)))
  }
})

// Web Push (used by the reminders feature).
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'The Merry Little Ledger', {
      body: data.body || 'You have a reminder',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url || '/today' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || '/today', self.location.origin)
  if (target.origin !== self.location.origin) return
  event.waitUntil(self.clients.openWindow(target.href))
})
