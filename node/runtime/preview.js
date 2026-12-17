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
function bootstrap({ origin, frame, closed }, serve) {
  const ready = Promise.withResolvers()
  const timer = setTimeout(() => ready.reject(Error('Preview worker unavailable at ' + origin)), 10000)
  closed.promise.then(() => ready.resolve())
  frame.hidden = true
  frame.src = origin + '/__preview.html'
  frame.onload = () => {
    const { port1, port2 } = new MessageChannel()
    closed.promise.then(() => port1.close())
    port1.onmessage = ({ data, ports: [reply] }) => {
      if (data.ready) ready.resolve()
      else if (data.error) ready.reject(Error(data.error))
      else if (reply) serve(data, reply, origin)
    }
    frame.contentWindow.postMessage('preview-connect', origin, [port2])
  }
  document.body.append(frame)
  return ready.promise.finally(() => clearTimeout(timer))
}

export function previewBridge(registry, { origins, dialog, signOut }) {
  const listeners = new Map()
  let editorWorker

  const form = dialog?.querySelector('form')
  function updateSignOut() {
    if (signOut) signOut.hidden = ![...listeners.values()].some(listener => listener.authorization)
  }
  if (signOut) signOut.onclick = () => {
    for (const listener of listeners.values()) listener.authorization = undefined
    updateSignOut()
  }
  dialog?.querySelector('button[type=button]').addEventListener('click', () => dialog.close('cancel'))

  function signIn(listener) {
    if (listener.pendingLogin) return listener.pendingLogin
    if (dialog.open) return
    const login = Promise.withResolvers()
    listener.pendingLogin = login.promise
    dialog.querySelector('strong').textContent = listener.port
    dialog.returnValue = ''
    const title = document.title
    document.title = 'Sign in · ' + listener.origin
    const timer = setTimeout(() => dialog.close('cancel'), 120000)
    listener.cancelLogin = () => dialog.close('cancel')
    dialog.onclose = () => {
      clearTimeout(timer)
      document.title = title
      if (dialog.returnValue === 'login' && listeners.has(listener.token)) {
        const bytes = new TextEncoder().encode(form.elements.username.value + ':' + form.elements.password.value)
        listener.authorization = 'Basic ' + btoa(String.fromCharCode(...bytes))
      }
      form.reset()
      listener.pendingLogin = listener.cancelLogin = undefined
      updateSignOut()
      login.resolve(listener.authorization)
    }
    dialog.showModal()
    return login.promise
  }

  async function serve({ origin, request, credentials }, reply, source) {
    try {
      const listener = [...listeners.values()].find(item => item.origin === origin)
      if (!listener) return reply.postMessage({ status: 410 })
      const { port, token } = listener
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
          request.headers.authorization = header
          result = await registry.request(port, request, token)
          if (result.status === 401 && listener.authorization === header) listener.authorization = undefined
        }
        updateSignOut()
      }
      reply.postMessage(result.error ? { status: result.error === 'ETIMEDOUT' ? 504 : 410 } : result)
    } catch (error) {
      reply.postMessage({ status: 500, body: error.message })
    } finally {
      reply.close()
    }
  }

  navigator.serviceWorker?.addEventListener('message', ({ data, ports: [reply] }) => {
    if (data?.type === 'preview-request' && reply) serve(data, reply)
  })

  async function start(listener) {
    if (!navigator.serviceWorker || !navigator.locks) throw Error('Preview requires service workers and Web Locks')
    editorWorker ??= navigator.serviceWorker.register('/preview-sw.js').then(() => navigator.serviceWorker.ready)
    listener.origin = await reserve(listener, listener.closed.promise)
    if (!listeners.has(listener.token)) return
    await Promise.all([editorWorker, bootstrap(listener, serve)])
    if (!listeners.has(listener.token)) return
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

  function sync() {
    const bindings = registry.bindings()
    for (const [token, listener] of listeners) {
      if (bindings.some(binding => binding.token === token)) continue
      listeners.delete(token)
      listener.cancelLogin?.()
      updateSignOut()
      listener.frame.remove()
      listener.link.remove()
      listener.closed.resolve()
    }
    for (const binding of bindings) {
      if (listeners.has(binding.token)) continue
      const listener = { ...binding, closed: Promise.withResolvers(),
        frame: document.createElement('iframe'), link: document.createElement('a') }
      listeners.set(binding.token, listener)
      listener.ready = start(listener)
      listener.ready.catch(error => console.warn(error.message))
    }
  }

  return {
    sync,
    async url({ token }) {
      const url = await listeners.get(token)?.ready
      if (!url) throw Error('Preview session ended')
      return url
    },
  }
}
