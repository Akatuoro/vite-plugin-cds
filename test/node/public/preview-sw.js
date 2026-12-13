importScripts('/preview-host.js')
const { preview, matches } = previewHosts
const bridge = '/__preview.html'
const cache = 'playground-bootstrap-v1'

self.addEventListener('install', event => event.waitUntil((async () => {
  if (preview) await (await caches.open(cache)).add(bridge)
  await self.skipWaiting()
})()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (!matches(url)) return
  if (preview && url.origin === location.origin && url.pathname === bridge) {
    event.respondWith(caches.open(cache).then(store => store.match(bridge)).then(hit => hit || fetch(request)))
    return
  }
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

function response({ status, headers, body }, request) {
  const fields = new Headers(headers)
  fields.set('cache-control', 'no-store')
  fields.set('referrer-policy', 'no-referrer')
  if (request.destination === 'iframe') {
    if (!fields.has('cross-origin-embedder-policy')) fields.set('cross-origin-embedder-policy', 'credentialless')
    if (!fields.has('cross-origin-resource-policy')) fields.set('cross-origin-resource-policy', 'cross-origin')
  }
  if (status === 410) body ??= 'Preview session ended'
  if (request.method === 'HEAD' || [204, 205, 304].includes(status)) body = null
  return new Response(body, { status, headers: fields })
}
