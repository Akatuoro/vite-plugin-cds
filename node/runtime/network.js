function networkError(code) {
  return Object.assign(new Error(code), { code })
}

export function createNetwork(channel, onChange = () => {}) {
  const servers = new Map()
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

  function exchange(message) {
    if (!channel) throw networkError('ECONNREFUSED')
    return new Promise((resolve, reject) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = ({ data }) => {
        port1.close()
        if (data.error) reject(networkError(data.error))
        else resolve(data)
      }
      try {
        channel.postMessage(message, [port2])
      } catch (error) {
        port1.close()
        port2.close()
        reject(error)
      }
    })
  }

  if (channel) {
    channel.onmessage = async ({ data, ports: [reply] }) => {
      if (data.type !== 'incoming' || !reply) return
      const handler = servers.get(data.port)
      incoming++
      changed()
      try {
        reply.postMessage(handler ? await handler(data.request) : { error: 'ECONNREFUSED' })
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
    listen(port, handler) {
      return track(async () => {
        const registration = await exchange({ type: 'listen', port })
        servers.set(registration.port, handler)
        return registration.port
      })
    },
    close(port) {
      if (!servers.has(port)) return
      channel.postMessage({ type: 'close', port })
      servers.delete(port)
      changed()
    },
    fetch(input, init) {
      return track(async () => {
        const request = new Request(input, init)
        const url = new URL(request.url)
        const hostname = url.hostname
        if (url.protocol !== 'http:' || !(hostname === 'localhost' || hostname === 'localhost.'
          || /^127(?:\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]')) {
          throw new TypeError('Only virtual HTTP loopback requests are available in the browser runtime')
        }
        const headers = Object.fromEntries(request.headers)
        headers.host ??= url.host
        const message = { url: url.pathname + url.search, method: request.method, headers }
        if (request.body) message.body = await request.arrayBuffer()
        const { status, headers: responseHeaders, body } = await exchange({
          type: 'request', port: Number(url.port || 80), request: message,
        })
        const noBody = request.method === 'HEAD' || [204, 205, 304].includes(status)
        const response = new Response(noBody ? null : body, { status, headers: responseHeaders })
        // Browser body readers can finish in a later task than the fetch itself.
        for (const method of ['text', 'json', 'arrayBuffer', 'bytes', 'blob', 'formData']) {
          const read = response[method]
          if (read) response[method] = () => track(() => read.call(response))
        }
        return response
      })
    },
    get active() {
      return pending > 0 || incoming > 0 || servers.size > 0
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
