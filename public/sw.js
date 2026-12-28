const CACHE_PREFIX = "zenway-"
const CACHE_NAME = `${CACHE_PREFIX}static-v2`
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
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  )
})

function isExcludedRequest(request) {
  if (request.method !== "GET") return true
  if (request.mode === "navigate") return true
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

// An obsolete hashed module may be rewritten by the SPA host to index.html
// with a successful HTTP status. Never poison the static cache with that HTML.
function cacheableStaticResponse(response, pathname) {
  if (!response || !response.ok || response.type !== "basic") return false
  if (/no-store/i.test(response.headers.get("cache-control") || "")) return false
  const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
  if (!type || type === "text/html" || type === "application/xhtml+xml") return false
  if (/\.js$/i.test(pathname)) return /^(?:text|application)\/(?:java|ecma)script$/.test(type)
  if (/\.css$/i.test(pathname)) return type === "text/css"
  return true
}

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (isExcludedRequest(request)) return

  const url = new URL(request.url)
  if (url.pathname.startsWith("/assets/") || STATIC_EXTENSIONS.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request)
        if (cached && cacheableStaticResponse(cached, url.pathname)) return cached
        const response = await fetch(request)
        if (cacheableStaticResponse(response, url.pathname)) {
          // Storage quota or eviction must not prevent successful module delivery.
          try { await cache.put(request, response.clone()) } catch { /* cache is best effort */ }
        }
        return response
      })
    )
  }
})
