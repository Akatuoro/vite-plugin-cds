import { WebSocketServer } from 'ws'

const previewHost = /^\d{1,5}-[0-9a-f]{32}\.localhost$/
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/
const excluded = new Set(['connection', 'upgrade', 'transfer-encoding', 'content-length', 'keep-alive',
  'proxy-authenticate', 'proxy-authorization', 'trailer', 'te', 'alt-svc', 'clear-site-data'])

function respond(res, { status, headers = {}, body, binary }) {
  try {
    for (const [name, value] of Object.entries(headers)) {
      if (excluded.has(name.toLowerCase())) continue
      res.setHeader(name, value)
    }
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    // Embedded documents must cooperate with the editor's cross-origin
    // isolation. Standalone tabs don't need an embedder policy.
    if (res.req.headers['sec-fetch-dest'] === 'iframe') {
      if (!res.hasHeader('Cross-Origin-Embedder-Policy')) res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
      if (!res.hasHeader('Cross-Origin-Resource-Policy')) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    }
    res.statusCode = status
    res.end(binary ? Buffer.from(body, 'base64') : body)
  } catch {
    res.destroy()
  }
}

// The browser owns all listeners. A single loopback connection per editor
// lets native iframe navigations and independent tabs reach them alike.
function configure(server) {
  const routes = new Map()
  const sockets = new WebSocketServer({ noServer: true })
  server.httpServer?.on('upgrade', (req, socket, head) => {
    if (req.url !== '/__preview') return
    const { host, origin } = req.headers
    if (!loopback.test(host) || origin !== (req.socket.encrypted ? 'https://' : 'http://') + host ||
        !localAddresses.has(req.socket.remoteAddress)) return socket.destroy()
    sockets.handleUpgrade(req, socket, head, ws => {
      const pending = new Map()
      let hosts = new Set()
      function unregister() {
        for (const hostname of hosts) if (routes.get(hostname) === forward) routes.delete(hostname)
      }
      function forward(hostname, req, res) {
        const id = crypto.randomUUID()
        const chunks = []
        let size = 0
        const timeout = setTimeout(() => {
          pending.delete(id)
          if (!res.writableEnded) res.writeHead(504).end()
        }, 20000)
        res.on('close', () => {
          clearTimeout(timeout)
          pending.delete(id)
        })
        req.on('data', chunk => {
          size += chunk.length
          if (size <= 16 * 1024 * 1024) chunks.push(chunk)
          else if (!res.writableEnded) res.writeHead(413).end()
        })
        req.on('end', () => {
          if (res.writableEnded || res.destroyed) return
          if (routes.get(hostname) !== forward) return res.writeHead(410).end()
          pending.set(id, res)
          const { method, url, headers } = req
          const body = size ? Buffer.concat(chunks).toString('base64') : undefined
          ws.send(JSON.stringify({ id, hostname, request: { method, url, headers, body } }))
        })
      }
      ws.on('message', bytes => {
        try {
          const message = JSON.parse(bytes)
          if (message.hosts) {
            unregister()
            hosts = new Set(message.hosts.filter(name => previewHost.test(name) && !routes.has(name)))
            for (const hostname of hosts) routes.set(hostname, forward)
            ws.send(JSON.stringify({ registered: message.sequence }))
          } else {
            const res = pending.get(message.id)
            if (!res) return
            pending.delete(message.id)
            respond(res, message)
          }
        } catch { ws.terminate() }
      })
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        unregister()
        for (const res of pending.values()) res.writeHead(410).end()
      })
    })
  })
  server.middlewares.use((req, res, next) => {
    const hostname = req.headers.host?.split(':')[0]
    if (!previewHost.test(hostname)) return next()
    const forward = routes.get(hostname)
    if (!forward || !localAddresses.has(req.socket.remoteAddress)) {
      return respond(res, { status: 410, body: 'Preview session ended' })
    }
    if (req.headers['service-worker']) return res.writeHead(403).end()
    forward(hostname, req, res)
  })
}

export function previewPlugin() {
  return { name: 'preview-origins', configureServer: configure, configurePreviewServer: configure }
}
