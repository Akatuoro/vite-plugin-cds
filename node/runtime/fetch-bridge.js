// Validate on the host. A sandbox can send messages without using its fetch shim.
function httpURL(value) {
  if (typeof value !== 'string') throw TypeError('Expected an HTTP(S) URL')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw TypeError('Expected an HTTP(S) URL without credentials')
  }
  return url
}

export function fetchPolicy(origins = []) {
  if (!Array.isArray(origins)) throw TypeError('fetchOrigins must be an array of HTTP(S) origins')
  return new Map(origins.map(entry => {
    const { origin: value, headers, proxy = {} } = typeof entry === 'string' ? { origin: entry } : entry
    const url = httpURL(value)
    if (!/^https?:\/\/[^/?#@*\\]+\/?$/i.test(value)) {
      throw TypeError('Expected an exact origin in fetchOrigins: ' + value)
    }
    if (headers !== undefined && !Array.isArray(headers)) throw TypeError('Expected an array of request header names')
    const routes = new Map()
    for (const [method, prefix] of Object.entries(proxy)) {
      if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method) ||
          typeof prefix !== 'string' || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix)) {
        throw TypeError('Expected an HTTP method and a same-origin proxy path')
      }
      routes.set(method, prefix)
    }
    return [url.origin, { headers: headers && new Set(headers.map(name => name.toLowerCase())), routes }]
  }))
}

export function createFetchBridge(origins) {
  const allowed = fetchPolicy(origins)
  return async function serveFetch({ url, method, headers, body }, reply, pending) {
    const controller = new AbortController()
    const abort = () => controller.abort()
    pending.add(abort)
    reply.onmessage = abort
    try {
      const target = httpURL(url)
      if (!allowed.has(target.origin)) throw TypeError('Fetch origin not allowed: ' + target.origin)
      const outgoing = new Headers(headers)
      for (const name of ['authorization', 'proxy-authorization', 'cookie', 'cookie2']) outgoing.delete(name)
      const { headers: permitted, routes } = allowed.get(target.origin)
      if (permitted) {
        for (const name of [...outgoing.keys()]) if (!permitted.has(name)) outgoing.delete(name)
      }
      // Decide before sending. Retrying a failed CORS request could duplicate a write.
      const prefix = routes.get(method)
      const endpoint = prefix ? new URL(prefix + target.pathname + target.search, location.origin) : target
      const response = await fetch(endpoint, {
        method, headers: outgoing, body, signal: controller.signal,
        mode: prefix ? 'same-origin' : 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      })
      const { status, statusText, type } = response
      const result = { url: target.href, status, statusText, type, headers: [...response.headers] }
      if (!response.body) return reply.postMessage(result)
      // Keep process teardown and request cancellation connected until EOF.
      const { readable, writable } = new TransformStream()
      reply.postMessage({ ...result, body: readable }, [readable])
      // A pipe failure is already visible to the reader on the other end.
      await response.body.pipeTo(writable, { signal: controller.signal }).catch(() => {})
    } catch (error) {
      reply.postMessage({ error: error.message })
    } finally {
      pending.delete(abort)
      reply.close()
    }
  }
}
