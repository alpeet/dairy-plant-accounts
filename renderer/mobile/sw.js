/**
 * Dairy Account Pro — mobile app service worker
 * =============================================
 * Caches the APP SHELL only (HTML, CSS, JS, icons) so the Home-Screen app opens
 * instantly and still opens offline.
 *
 * It deliberately never caches an /api/ response: accounting figures must
 * always come from the server, and a stale cached balance shown as live would
 * be worse than an honest "you are offline" banner. The app marks offline data
 * itself, in memory, with a visible banner.
 */

const CACHE = 'dairy-mobile-shell-v1';
const SHELL = [
    '/m',
    '/m/mobile.css',
    '/m/mobile.js',
    '/m/manifest.webmanifest',
    '/m/icon-180.png',
    '/m/icon-192.png',
    '/m/icon-512.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    // Never serve accounting data from the cache.
    if (url.pathname.startsWith('/api/')) return;

    event.respondWith(
        fetch(request)
            .then((response) => {
                if (response && response.ok && url.pathname.startsWith('/m')) {
                    const copy = response.clone();
                    caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
                }
                return response;
            })
            .catch(() => caches.match(request).then((hit) => hit || caches.match('/m')))
    );
});
