/*
 * fairyground service worker.
 *
 * Strategy:
 *  - HTML pages: network first, fall back to the cached copy when offline.
 *  - Everything else on the same origin (engine, WASM, scripts, themes,
 *    piece and board graphics): cache first, updated in the background.
 * Cross-origin requests (fonts) are left to the browser.
 *
 * Every same-origin response also gets the cross-origin isolation headers
 * (COOP/COEP), so the multi-threaded engine works on hosts that cannot set
 * response headers themselves, such as GitHub Pages.
 */
const CACHE_NAME = "fairyground-v1";
const PRECACHE = [
  "./",
  "./index.html",
  "./advanced.html",
  "./resources.html",
  "./manifest.webmanifest",
  "./assets/app.css",
  "./assets/chessground.css",
  "./assets/generated.css",
  "./assets/theme-backgrounds.css",
  "./assets/theme-default.css",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function withIsolation(response) {
  if (!response || response.status === 0) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isHTMLRequest(request) {
  return (
    request.mode === "navigate" ||
    (request.headers.get("accept") || "").includes("text/html")
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (isHTMLRequest(request)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, copy))
            .catch(() => undefined);
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((cached) => cached || caches.match("./index.html")),
        )
        .then(withIsolation),
    );
    return;
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined);
          }
          return response;
        })
        .catch(() => cached);
      return Promise.resolve(cached || network).then(withIsolation);
    }),
  );
});
