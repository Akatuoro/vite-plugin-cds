import { pipeline } from 'node:stream/promises'
import { fetchPolicy } from './fetch-bridge.js'

// Each prefix belongs to one fixed upstream. Neither the URL nor request
// headers supplied by the browser can select another host.
export function fetchProxy(origins) {
  const routes = new Map()
  for (const [origin, policy] of fetchPolicy(origins)) {
    for (const [method, prefix] of policy.routes) {
      const route = routes.get(prefix)
      for (const other of routes.keys()) {
        if (other.startsWith(prefix + '/') || prefix.startsWith(other + '/') ||
            (other === prefix && route.origin !== origin)) throw TypeError('Conflicting proxy prefix: ' + prefix)
      }
      const methods = route?.methods ?? new Set()
      methods.add(method)
      routes.set(prefix, { origin, methods, headers: policy.headers })
    }
  }

  function configure(server) {
    for (const [prefix, route] of routes) {
      server.middlewares.use(prefix, async (req, res) => {
        const { method, headers, url } = req
        const fail = status => { res.statusCode = status; res.end() }
        if (headers['sec-fetch-site'] !== 'same-origin' || headers['sec-fetch-mode'] !== 'same-origin') return fail(403)
        if (!route.methods.has(method)) return fail(405)
        if (!url.startsWith('/')) return fail(400)
        const outgoing = new Headers()
        for (const name of ['accept', 'content-type', 'content-encoding']) {
          if (headers[name] && (!route.headers || route.headers.has(name))) outgoing.set(name, headers[name])
        }
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        try {
          const upstream = await fetch(route.origin + url, {
            method, headers: outgoing, redirect: 'error', signal: controller.signal,
            body: method === 'GET' || method === 'HEAD' ? undefined : req, duplex: 'half',
          })
          res.statusCode = upstream.status
          // Fetch has decoded the body. Never forward cookies or browser policy headers.
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('X-Content-Type-Options', 'nosniff')
          res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream')
          if (upstream.body) await pipeline(upstream.body, res)
          else res.end()
        } catch {
          if (res.headersSent) res.destroy()
          else fail(502)
        }
      })
    }
  }

  return { name: 'sandbox-fetch-proxy', configureServer: configure, configurePreviewServer: configure }
}
