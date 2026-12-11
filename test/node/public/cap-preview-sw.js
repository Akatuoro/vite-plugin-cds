const prefix = new URL('./__cap/', self.location).pathname
const methods = ['GET', 'HEAD']

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('message', event => {
  if (event.data?.type === 'cap-client' && event.source?.id) event.ports[0]?.postMessage(event.source.id)
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin === self.location.origin && url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event.request, url))
  }
})

async function serve(request, url) {
  if (!methods.includes(request.method)) return new Response('Method not allowed', { status: 405 })
  const [ownerId, token, ...path] = url.pathname.slice(prefix.length).split('/')
  const identifier = /^[a-z0-9-]+$/i
  const owner = identifier.test(ownerId) && token && identifier.test(token) && await self.clients.get(ownerId)
  if (!owner) return new Response('CAP preview session ended', { status: 410 })
  const headers = {}
  for (const name of ['accept', 'accept-language', 'if-match', 'if-none-match', 'prefer']) {
    if (request.headers.has(name)) headers[name] = request.headers.get(name)
  }

  const result = await new Promise(resolve => {
    const { port1, port2 } = new MessageChannel()
    const finish = response => {
      clearTimeout(timer)
      port1.close()
      resolve(response)
    }
    const timer = setTimeout(() => finish({ status: 504, body: 'CAP request timed out' }), 5000)
    port1.onmessage = ({ data }) => finish(data)
    owner.postMessage({
      type: 'cap-request', token,
      request: { url: '/' + path.join('/') + url.search, method: request.method, headers },
    }, [port2])
  })

  const mount = prefix + ownerId + '/' + token + '/'
  const assets = url.origin + mount
  const responseHeaders = new Headers({
    'cache-control': 'no-store',
    'content-security-policy': [
      'sandbox allow-same-origin', "default-src 'none'",
      "style-src " + assets + " 'unsafe-inline'", 'img-src ' + assets + ' data:',
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
    ].join('; '),
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  for (const name of ['content-type', 'odata-version', 'etag']) {
    if (result.headers?.[name]) responseHeaders.set(name, result.headers[name])
  }

  let body = request.method === 'HEAD' || [204, 205, 304].includes(result.status) ? null : result.body
  if (typeof body === 'string' && responseHeaders.get('content-type')?.startsWith('text/html')) {
    body = body.replace(/(\b(?:href|src)=")\/(?!\/)/g, '$1' + mount)
  }
  return new Response(body, { status: result.status, headers: responseHeaders })
}
