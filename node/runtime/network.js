import { exchange as httpExchange } from '../polyfills/http.js'

function loopback(host) {
  return ['localhost', 'localhost.', '::1', '[::1]'].includes(host) || /^127(?:\.\d{1,3}){3}$/.test(host)
}

function networkError(code) {
  return Object.assign(new Error(code), { code })
}

export function createNetwork(channel, onChange = () => {}, previewSocket) {
  const servers = new Map()
  const sockets = new Set()
  const idleWaiters = new Set()
  let pending = 0
  let incoming = 0

  function changed() {
    if (pending === 0) {
      for (const resolve of idleWaiters) resolve()
      idleWaiters.clear()
    }
    onChange()
  }

  async function track(operation) {
    pending++
    changed()
    try {
      return await operation()
    } finally {
      pending--
      changed()
    }
  }

  async function exchange(message, signal) {
    if (!channel) throw networkError('ECONNREFUSED')
    signal?.throwIfAborted()
    const { port1, port2 } = new MessageChannel()
    const reply = Promise.withResolvers()
    function abort() {
      port1.postMessage('abort')
      reply.reject(signal.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    port1.onmessage = ({ data }) => reply.resolve(data)
    try {
      channel.postMessage(message, [port2, message.socket, message.body].filter(Boolean))
      const data = await reply.promise
      if (data.error) throw message.type === 'fetch' ? TypeError(data.error) : networkError(data.error)
      return data
    } finally {
      signal?.removeEventListener('abort', abort)
      port1.close()
    }
  }

  async function externalFetch(request) {
    const { url, method, signal } = request
    signal.throwIfAborted()
    const body = request.body ? await request.arrayBuffer() : null
    const result = await exchange({ type: 'fetch', url, method, headers: [...request.headers], body }, signal)
    // After headers arrive, cancellation propagates through the transferred stream.
    const stream = result.body?.pipeThrough(new TransformStream(), { signal })
    const response = new Response(stream, result)
    Object.defineProperties(response, { url: { value: result.url }, type: { value: result.type } })
    return response
  }

  if (channel) {
    channel.onmessage = async ({ data, ports: [reply] }) => {
      const server = servers.get(data.port)
      if (data.type === 'connection' && reply) {
        if (server) server.accept(reply)
        else reply.postMessage('close')
        return
      }
      if (data.type === 'upgrade' && reply) return previewSocket(data, reply)
      if (data.type !== 'incoming' || !reply) return
      const handler = server?.handler
      incoming++
      changed()
      try {
        const controller = new AbortController()
        reply.onmessage = () => controller.abort()
        const result = handler ? await handler({ ...data.request, signal: controller.signal }) : { error: 'ECONNREFUSED' }
        reply.postMessage(result, result.body instanceof ReadableStream ? [result.body] : [])
      } catch (error) {
        reply.postMessage({ status: 500, body: String(error) })
      } finally {
        reply.close()
        incoming--
        changed()
      }
    }
  }

  return {
    track,
    connect(host, port) {
      return track(async () => {
        if (!loopback(host)) throw networkError('ENETUNREACH')
        const { port1, port2 } = new MessageChannel()
        try {
          await exchange({ type: 'connect', port, socket: port2 })
          return port1
        } catch (error) {
          port1.close()
          throw error
        }
      })
    },
    retain(socket) {
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket); changed() })
    },
    listen(port, handler, accept) {
      return track(async () => {
        const registration = await exchange({ type: 'listen', port, tcp: !handler })
        servers.set(registration.port, { handler, accept })
        return registration.port
      })
    },
    setUpgrade(port, enabled) {
      channel.postMessage({ type: 'socket', port, enabled })
    },
    close(port) {
      if (!servers.has(port)) return
      channel.postMessage({ type: 'close', port })
      servers.delete(port)
      changed()
    },
    track, loopback,
    fetch(input, init) {
      return track(async () => {
        const request = new Request(input, init)
        const url = new URL(request.url)
        let response
        if (url.protocol === 'http:' && loopback(url.hostname)) {
          const headers = Object.fromEntries(request.headers)
          headers.host ??= url.host
          const { status, headers: responseHeaders, body } = await httpExchange({
            host: url.hostname, port: Number(url.port || 80), url: url.pathname + url.search,
            method: request.method, headers, body: request.body, signal: request.signal,
          })
          response = new Response(body, { status, headers: responseHeaders })
        } else response = await externalFetch(request)
        // Browser body readers can finish in a later task than the fetch itself.
        for (const method of ['text', 'json', 'arrayBuffer', 'bytes', 'blob', 'formData']) {
          const read = response[method]
          if (read) response[method] = () => track(() => read.call(response))
        }
        return response
      })
    },
    get active() {
      return pending > 0 || incoming > 0 || servers.size > 0 || sockets.size > 0
    },
    async idle() {
      do {
        if (pending > 0) await new Promise(resolve => idleWaiters.add(resolve))
        // Let fetch continuations consume the response and write their output.
        await new Promise(resolve => setTimeout(resolve, 0))
      } while (pending > 0)
    },
  }
}
