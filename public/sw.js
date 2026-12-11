/* Madar Suite service worker — caches static assets only.
 *
 * The app shell (index.html) is never cached. The gate injects the signed
 * license into that document on every request, so a cached copy would keep
 * showing an old package after an extension, or keep an expired copy looking
 * licensed. Navigations therefore always go to the network; if the gate cannot
 * be reached the customer sees a short offline notice instead of a stale shell.
 */
const CACHE = 'madar-suite-v3';

const OFFLINE_HTML = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e7ecf7;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;padding:24px">
<div><h1 style="font-size:20px;margin:0 0 10px">مدار سويت</h1>
<p style="opacity:.8;line-height:1.8;margin:0">محتاج اتصال بالسيرفر عشان يتأكد الترخيص.<br>راجع الشبكة وحاول تاني.</p></div></body></html>`;

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // Never serve the license-bearing document from cache.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request, { cache: 'no-store' }).catch(
        () => new Response(OFFLINE_HTML, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } }),
      ),
    );
    return;
  }

  // Static assets: cache-first, refreshed in the background. A new build ships
  // with a new CACHE name, so old assets are dropped on activate.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const network = fetch(e.request)
        .then((r) => {
          if (r.ok && r.type === 'basic') {
            const copy = r.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return r;
        })
        .catch(() => hit);
      return hit || network;
    }),
  );
});
