let authorization, challenge
export function previewAuth(onChallenge) {
  authorization = undefined
  challenge = onChallenge
}

function hostname({ port, token }) {
  return port + '-' + token.replaceAll('-', '') + '.localhost'
}

function urlFor(binding) {
  const url = new URL('/', location.href)
  url.hostname = hostname(binding)
  return url.href
}

function encode(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(text)
}

export function previewBridge(registry) {
  let socket, sequence = 0, registration
  const bindings = new Map()
  const origins = document.querySelector('#origins')

  async function serve(host, request) {
    const binding = bindings.get(host)
    if (!binding) return { status: 410, body: 'Preview session ended' }
    const { port, token } = binding
    const embedded = request.headers['sec-fetch-dest'] === 'iframe'
    if (authorization?.token === token && (embedded || request.headers['sec-fetch-site'] === 'same-origin')) {
      request.headers.authorization ??= authorization.header
    }
    const result = await registry.request(port, request, token)
    if (result.error) return { status: result.error === 'ETIMEDOUT' ? 504 : 410 }
    if (embedded && result.status === 401 && /^Basic\b/i.test(result.headers?.['www-authenticate'])) {
      challenge?.(urlFor(binding), port, request.url, (username, password) => {
        authorization = { token, header: 'Basic ' + encode(new TextEncoder().encode(username + ':' + password)) }
      })
    }
    return result
  }

  // Editor-side fetches can still query a virtual server while offline.
  // Never synthesize documents or subresources on the editor origin.
  navigator.serviceWorker?.addEventListener('message', async ({ data, ports: [reply] }) => {
    if (data?.type !== 'preview-request' || !reply) return
    reply.postMessage(await serve(data.hostname, data.request))
    reply.close()
  })

  function linkFor(binding) {
    const link = document.createElement('a')
    link.href = urlFor(binding)
    link.textContent = link.origin
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    return link
  }

  function publish() {
    socket.send(JSON.stringify({ hosts: [...bindings.keys()], sequence }))
  }

  function connect() {
    const ws = new WebSocket('/__preview')
    ws.onopen = publish
    ws.onmessage = async ({ data }) => {
      const { id, hostname, request, registered } = JSON.parse(data)
      if (registered) {
        if (registered !== sequence) return
        origins.replaceChildren(...Array.from(bindings.values(), linkFor))
        registration?.resolve()
        registration = undefined
        return
      }
      if (request.body) request.body = Uint8Array.from(atob(request.body), c => c.charCodeAt(0)).buffer
      const result = await serve(hostname, request)
      const binary = result.body != null && typeof result.body !== 'string'
      const body = binary ? encode(new Uint8Array(result.body)) : result.body
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, ...result, binary, body }))
    }
    ws.onclose = () => {
      if (ws !== socket) return
      origins.replaceChildren()
      if (bindings.size && navigator.onLine) setTimeout(sync, 1000)
    }
    return ws
  }

  function sync() {
    bindings.clear()
    for (const binding of registry.bindings()) bindings.set(hostname(binding), binding)
    if (!bindings.size && !socket) return
    sequence++
    registration ??= Promise.withResolvers()
    if (!navigator.onLine) return
    if (!socket || socket.readyState >= WebSocket.CLOSING) socket = connect()
    else if (socket.readyState === WebSocket.OPEN) publish()
  }
  window.addEventListener('online', sync)

  let worker
  return {
    sync,
    async url(binding) {
      worker ??= navigator.serviceWorker?.register('./preview-sw.js').then(() => navigator.serviceWorker.ready).catch(() => {})
      await worker
      if (registration && navigator.onLine) {
        let timer
        try {
          await Promise.race([registration.promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Preview relay unavailable')), 5000)
          })])
        } finally {
          clearTimeout(timer)
        }
      }
      return urlFor(binding)
    },
  }
}
