import reload from './watch-client.js?raw'
import socketClient from './socket-client.js?raw'

function originFor(name) {
  const url = new URL(previewHosts.editor)
  url.hostname = name + '.' + url.hostname
  return url.origin
}

// The lock is scoped to the editor origin and released automatically on tab close.
function reserve(binding, lifetime) {
  const acquired = Promise.withResolvers()
  navigator.locks.request('preview:' + binding.port, { ifAvailable: true }, lock => {
    const suffix = lock ? '' : '-' + binding.token.replaceAll('-', '')
    acquired.resolve(originFor(binding.port + suffix))
    if (lock) return lifetime
  }).catch(acquired.reject)
  return acquired.promise
}

// A persistent document on the preview origin lets a restarted service worker
// rediscover its owner without keeping the worker alive or modifying app HTML.
function bootstrap({ origin, frame, closed, clients, owner }, serve, registry) {
  const ready = Promise.withResolvers()
  closed.promise.then(() => ready.resolve())
  frame.hidden = true
  frame.src = origin + '/__preview.html'
  frame.onload = () => {
    const { port1, port2 } = new MessageChannel()
    closed.promise.then(() => port1.close())
    port1.onmessage = ({ data, ports: [reply] }) => {
      if (data.ready) ready.resolve()
      else if (data.error) ready.reject(Error(data.error))
      else if (reply && owner && data.type === 'preview-socket') {
        registry.upgrade(owner, data.port, { url: data.url, protocols: data.protocols, headers: { origin } }, reply)
      } else if (reply && owner && data.type === 'preview-hot') {
        if (!owner.watch) return reply.close()
        clients.add(reply)
        reply.onmessage = ({ data, ports: [hot] }) => {
          if (hot && typeof data?.base === 'string') owner.connect(data.base, hot)
          else if (data === 'close') { clients.delete(reply); reply.close() }
        }
      } else if (reply) serve(data, reply, origin)
    }
    frame.contentWindow.postMessage('preview-connect', origin, [port2])
  }
  document.body.append(frame)
  return ready.promise
}

export function warmPreview(port) {
  return navigator.locks.request('preview:' + port, { ifAvailable: true }, async lock => {
    if (!lock) return
    const origin = originFor(port)
    const frame = document.createElement('iframe')
    const closed = Promise.withResolvers()
    const deadline = Promise.withResolvers()
    const timer = setTimeout(() => deadline.reject(Error('Preview cache timed out')), 10000)
    try {
      await Promise.race([bootstrap({ origin, frame, closed }, (_, reply) => reply.postMessage({ status: 410 })), deadline.promise])
    } finally {
      clearTimeout(timer)
      closed.resolve()
      frame.remove()
    }
  })
}

export function previewBridge(registry, { origins, dialog, signOut, ensureWorker }) {
  const listeners = new Map()
  const events = new AbortController()
  const { signal } = events
  let editorWorker

  const form = dialog?.querySelector('form')
  function updateSignOut() {
    if (signOut) signOut.hidden = ![...listeners.values()].some(listener => listener.authorization)
  }
  signOut?.addEventListener('click', () => {
    for (const listener of listeners.values()) listener.authorization = undefined
    updateSignOut()
  }, { signal })
  dialog?.querySelector('button[type=button]').addEventListener('click', () => dialog.close('cancel'), { signal })

  function signIn(listener) {
    if (listener.pendingLogin) return listener.pendingLogin
    if (dialog.open || listeners.get(listener.token) !== listener) return
    const login = Promise.withResolvers()
    listener.pendingLogin = login.promise
    dialog.querySelector('strong').textContent = listener.port
    dialog.returnValue = ''
    const title = document.title
    document.title = 'Sign in · ' + listener.origin
    const timer = setTimeout(() => dialog.close('cancel'), 120000)
    listener.cancelLogin = () => {
      dialog.close('cancel')
      finish()
    }
    function finish() {
      dialog.removeEventListener('close', finish)
      clearTimeout(timer)
      document.title = title
      if (dialog.returnValue === 'login' && listeners.get(listener.token) === listener) {
        const bytes = new TextEncoder().encode(form.elements.username.value + ':' + form.elements.password.value)
        listener.authorization = 'Basic ' + btoa(String.fromCharCode(...bytes))
      }
      form.reset()
      listener.pendingLogin = listener.cancelLogin = undefined
      updateSignOut()
      login.resolve(listener.authorization)
    }
    dialog.addEventListener('close', finish)
    dialog.showModal()
    return login.promise
  }

  async function serve({ origin, request, credentials }, reply, source) {
    try {
      const listener = [...listeners.values()].find(item => item.origin === origin)
      if (!listener) return reply.postMessage({ status: 410 })
      const { port, token } = listener
      const sockets = () => [...listeners.values()].filter(item => item.origin && registry.socket(listener.owner, item.port))
      if (request.method === 'GET' || request.method === 'HEAD') {
        const path = request.url.split('?')[0]
        let body
        if (path === '/__socket.js' && sockets().length) body = socketClient
        if (listener.owner.watch && path === '/__reload.js') body = reload
        if (body) return reply.postMessage({ status: 200, headers: { 'content-type': 'text/javascript' }, body })
      }
      // Only the app's own origin can request or reuse its credentials.
      const authenticate = origin === source && credentials !== 'omit' && !('authorization' in request.headers)
      const sent = authenticate && listener.authorization
      if (sent) request.headers.authorization = sent
      let result = await registry.request(port, request, token)
      if (dialog && authenticate && result.status === 401 && /^Basic\b/i.test(result.headers?.['www-authenticate'])) {
        if (listener.authorization === sent) listener.authorization = undefined
        reply.postMessage({ authenticating: true })
        const header = listener.authorization || await signIn(listener)
        if (header) {
          result.body?.cancel?.()
          request.headers.authorization = header
          result = await registry.request(port, request, token)
          if (result.status === 401 && listener.authorization === header) listener.authorization = undefined
        }
        updateSignOut()
      }
      if (result.status === 200 && result.headers?.['content-type']?.startsWith('text/html')) {
        result.liveReload = listener.owner.watch
        result.sockets = sockets().map(({ port, origin }) => [port, origin])
      }
      if (result.error) reply.postMessage({ status: result.error === 'ETIMEDOUT' ? 504 : 410 })
      else reply.postMessage(result, result.body instanceof ReadableStream ? [result.body] : [])
    } catch (error) {
      reply.postMessage({ status: 500, body: error.message })
    } finally {
      reply.close()
    }
  }

  navigator.serviceWorker?.addEventListener('message', ({ data, ports: [reply] }) => {
    if (data?.type === 'preview-request' && reply) serve(data, reply)
  }, { signal })

  async function start(listener) {
    if (!globalThis.previewHosts) throw Error('Load /preview-host.js before starting a browser preview')
    if (!navigator.serviceWorker || !navigator.locks) throw Error('Preview requires service workers and Web Locks')
    editorWorker ??= (ensureWorker ? ensureWorker() :
      navigator.serviceWorker.register('/preview-sw.js').then(() => navigator.serviceWorker.ready))
      .catch(error => { editorWorker = undefined; throw error })
    const closed = listener.closed.promise
    const deadline = Promise.withResolvers()
    const timer = setTimeout(() => deadline.reject(Error('Preview worker unavailable on port ' + listener.port)), 10000)
    try {
      const reserved = reserve(listener, closed).then(origin => {
        if (listeners.get(listener.token) !== listener) return
        listener.origin = origin
        return bootstrap(listener, serve, registry)
      })
      await Promise.race([Promise.all([editorWorker, reserved]), closed, deadline.promise])
    } finally {
      clearTimeout(timer)
    }
    if (listeners.get(listener.token) !== listener) return
    const link = listener.link
    link.dataset.port = listener.port
    link.dataset.pid = listener.owner.pid
    link.href = listener.origin + '/'
    link.title = listener.origin
    link.textContent = 'localhost:' + listener.port
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    origins?.append(link)
    return link.href
  }

  function close(listener) {
    if (listeners.get(listener.token) !== listener) return
    listeners.delete(listener.token)
    listener.cancelLogin?.()
    updateSignOut()
    for (const client of listener.clients) client.close()
    listener.frame.remove()
    listener.link.remove()
    listener.closed.resolve()
  }

  function sync() {
    if (signal.aborted) return
    const bindings = registry.bindings().filter(binding => !binding.tcp)
    for (const [token, listener] of listeners) {
      if (bindings.some(binding => binding.token === token)) continue
      close(listener)
    }
    for (const binding of bindings) {
      if (listeners.has(binding.token)) continue
      const listener = { ...binding, clients: new Set(), closed: Promise.withResolvers(),
        frame: document.createElement('iframe'), link: document.createElement('a') }
      listeners.set(binding.token, listener)
      listener.ready = start(listener)
      listener.ready.catch(error => {
        close(listener)
        console.warn(error.message)
      })
    }
  }

  return {
    sync,
    dispose() {
      events.abort()
      for (const listener of listeners.values()) close(listener)
    },
    notify(owner, event) {
      for (const listener of listeners.values()) {
        if (listener.owner === owner) for (const client of listener.clients) client.postMessage(event)
      }
    },
    async url({ token }) {
      const url = await listeners.get(token)?.ready
      if (!url) throw Error('Preview session ended')
      return url
    },
  }
}
