// The build prepends a list of the static files for one editor release.
// Preview origins have their own workers. Never cache requests to a virtual
// port, project code, registry responses or arbitrary same-origin resources.
importScripts('/preview-sw.js')

const { version, files, aliases, dev } = self.playgroundBuild
const prefix = 'playground-runtime-'
const runtime = prefix + version
const assets = new Set(files)

self.addEventListener('install', event => event.waitUntil((async () => {
  const store = await caches.open(runtime)
  try {
    await store.addAll(files.map(file => new Request(file, {
      cache: 'reload', headers: dev ? { 'X-Playground-Build': version } : {},
    })))
  } catch (error) {
    await caches.delete(runtime)
    throw error
  }
})()))

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && name !== runtime) await caches.delete(name)
  }
})()))

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.headers.has('range')) return
  const url = new URL(request.url)
  if (url.origin !== location.origin) return
  const navigation = request.mode === 'navigate' && ['/', '/index.html'].includes(url.pathname)
  const path = navigation ? '/index.html' : aliases[url.pathname] ?? url.pathname
  if (!navigation && (url.search || !assets.has(path))) return
  event.respondWith((async () => {
    // Production assets from the dev server only exist in the offline
    // bundle. Never fall back to Vite's HTML handler for their module URLs.
    if (navigator.onLine && (navigation || dev && !path.startsWith('/assets/'))) {
      try {
        const response = await fetch(request)
        if (response.ok) return response
      } catch {}
    }
    const store = await caches.open(runtime)
    const result = await store.match(path, { ignoreVary: true })
    return result ?? fetch(request)
  })())
})
