const CACHE_NAME = "zenway-static-v1"
const STATIC_EXTENSIONS = /\.(?:js|css|svg|png|woff2|webp|ico|webmanifest)$/i

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  )
})

function isExcludedRequest(request) {
  if (request.method !== "GET") return true
  if (request.headers.has("authorization")) return true

  const url = new URL(request.url)
  // Never cache cross-origin APIs (Supabase auth, REST, storage, realtime, OSRM)
  if (url.origin !== self.location.origin) return true
  // Never cache admin routes, auth callbacks, or API paths
  if (
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/auth") ||
    url.pathname.startsWith("/rest") ||
    url.pathname.startsWith("/functions")
  ) {
    return true
  }
  return false
}

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (isExcludedRequest(request)) return

  const url = new URL(request.url)

  // Network-first for HTML navigation so auth redirects and updates always stay fresh
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() => caches.match("/"))
    )
    return
  }

  // Cache static build assets only
  if (url.pathname.startsWith("/assets/") || STATIC_EXTENSIONS.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const networkFetch = fetch(request).then((response) => {
            if (response && response.ok && response.type === "basic") {
              cache.put(request, response.clone())
            }
            return response
          })
          return cached || networkFetch
        })
      )
    )
  }
})
