self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

// Only the owning editor's programmatic reads need an offline shortcut.
// Navigations and all app traffic go directly to the preview origin.
self.addEventListener('fetch', event => {
  const { request, clientId } = event
  const url = new URL(request.url)
  if (!clientId || request.destination || request.method !== 'GET' || request.mode !== 'cors' ||
      url.protocol !== location.protocol || url.port !== location.port ||
      !/^\d{1,5}-[0-9a-f]{32}\.localhost$/.test(url.hostname)) return
  event.respondWith(read(clientId, request, url))
})

async function read(id, request, url) {
  const client = await self.clients.get(id)
  if (!client) return new Response(null, { status: 410 })
  const { port1, port2 } = new MessageChannel()
  const result = await new Promise(resolve => {
    const timeout = setTimeout(() => resolve({ status: 504 }), 16000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timeout)
      resolve(data)
    }
    client.postMessage({
      type: 'preview-request', hostname: url.hostname,
      request: { url: url.pathname + url.search, method: 'GET', headers: Object.fromEntries(request.headers) },
    }, [port2])
  })
  port1.close()
  return new Response([204, 205, 304].includes(result.status) ? null : result.body, result)
}
