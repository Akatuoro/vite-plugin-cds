importScripts('/preview-host.js')
const { preview, matches } = previewHosts
// Vite's WASI workers need a real, isolated origin even without a network.
// The editor primes a dedicated random hostname for each local session.
const vite = /^vite-[0-9a-f-]{36}\./.test(location.hostname)
const bridge = vite ? '/__vite.html' : '/__preview.html'
const cache = 'playground-bootstrap-v2'

self.addEventListener('install', event => event.waitUntil((async () => {
  if (preview || vite) await (await caches.open(cache)).add(bridge)
  await self.skipWaiting()
})()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if ((preview || vite) && url.origin === location.origin && url.pathname === bridge) {
    event.respondWith(caches.open(cache).then(store => store.match(bridge)).then(hit =>
      hit?.type === 'basic' && hit.url === url.href ? hit : fetch(request)))
    return
  }
  if (vite || !matches(url)) return
  // The editor can read its own virtual APIs. Preview documents use native
  // navigation and fetch, including scripts served by other virtual ports.
  if (!preview && (!event.clientId || request.destination || request.method !== 'GET' || request.mode !== 'cors')) return
  if (preview && url.origin !== location.origin && request.mode !== 'no-cors') return
  event.respondWith(serve(event, url))
})

async function serve({ request, clientId }, url) {
  const owner = preview
    ? (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
        .find(client => client.frameType === 'nested' && new URL(client.url).pathname === bridge)
    : await self.clients.get(clientId)
  if (!owner) return response({ status: 410 }, request)
  const headers = Object.fromEntries(request.headers)
  headers.host = url.host
  const message = {
    type: 'preview-request', origin: url.origin, credentials: request.credentials,
    request: { url: url.pathname + url.search, method: request.method, headers },
  }
  if (request.body) message.request.body = await request.arrayBuffer()
  const { port1, port2 } = new MessageChannel()
  const result = await new Promise(resolve => {
    const timeout = () => resolve({ status: 504 })
    let timer = setTimeout(timeout, 16000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      // Allow time for the editor's sign-in dialog and one HTTP retry.
      if (data.authenticating) timer = setTimeout(timeout, 140000)
      else resolve(data)
    }
    owner.postMessage(message, [port2])
  })
  port1.close()
  return response(result, request)
}

async function response({ status, headers, body, liveReload, sockets }, request) {
  const fields = new Headers(headers)
  fields.set('cache-control', 'no-store')
  fields.set('referrer-policy', 'no-referrer')
  if (request.destination === 'iframe') {
    if (!fields.has('cross-origin-embedder-policy')) fields.set('cross-origin-embedder-policy', 'credentialless')
    if (!fields.has('cross-origin-resource-policy')) fields.set('cross-origin-resource-policy', 'cross-origin')
  }
  if ((liveReload || sockets?.length) && request.mode === 'navigate' && request.method === 'GET') {
    fields.delete('content-length')
    if (body instanceof ReadableStream) body = await new Response(body).arrayBuffer()
    if (sockets?.length) {
      const routes = new Map(sockets)
      const script = '<script src="/__socket.js" data-routes="' + encodeURIComponent(JSON.stringify(sockets)) + '"></script>'
      let html = typeof body === 'string' ? body : new TextDecoder().decode(body)
      // Loopback scripts served by this job must use its reserved browser origins.
      html = html.replace(/(<script\b[^>]*?\ssrc=["'])http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(?=\/)/gi,
        (match, prefix, port) => {
          if (!routes.has(+port)) return match
          // The application supplied its own client for this endpoint.
          liveReload = false
          return prefix + routes.get(+port)
        })
      body = html.replace(/^(\s*(?:<!doctype[^>]*>)?)/i, '$1' + script)
    }
    if (liveReload) body = new Blob([body, '<script type="module" src="/__reload.js"></script>'])
  }
  if (status === 410) body ??= 'Preview session ended'
  if (request.method === 'HEAD' || [204, 205, 304].includes(status)) body = null
  return new Response(body, { status, headers: fields })
}

// Transfer the page's update port once. Updates then survive worker suspension.
self.addEventListener('message', event => {
  if (!preview || !['preview-hot', 'preview-socket'].includes(event.data?.type) || !event.ports[0] ||
      !event.source?.url || new URL(event.source.url).origin !== location.origin) return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const owner = clients.find(client => client.frameType === 'nested' && new URL(client.url).pathname === bridge)
    owner?.postMessage(event.data, event.ports)
  }))
})
