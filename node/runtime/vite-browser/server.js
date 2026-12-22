import { script } from '../scripts.js'

let assets
async function loadAssets() {
  const read = async file => {
    const response = await fetch('/__vite-browser/' + file)
    if (!response.ok) throw Error('Cannot load ' + file)
    return file.endsWith('.wasm') ? response.arrayBuffer() : response.text()
  }
  const [server, worker, binary, client, env, transport] = await Promise.all([
    'server.js', 'wasi-worker-browser.mjs', 'rolldown-binding.wasm32-wasi.wasm', 'client.mjs', 'env.mjs', 'transport.js',
  ].map(read))
  return { source: script(server, false), wasi: { worker: script(worker, false), binary }, client, env, transport }
}

export function startVite(root, disk, base = '/', options = {}, offlineVite) {
  const frame = document.createElement('iframe')
  const { port1: worker, port2 } = new MessageChannel()
  const pending = new Map()
  let sequence = 0, failure, startup
  function close(error = Error('Vite stopped')) {
    failure = error
    clearTimeout(startup)
    frame.remove()
    worker.close()
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  worker.onmessage = ({ data: { id, result, error, failed, text } }) => {
    clearTimeout(startup)
    if (failed) return close(Error(text))
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    if (error) request.reject(Error(error))
    else request.resolve(result)
  }
  function call(method, value, source) {
    if (failure) return Promise.reject(failure)
    const id = ++sequence
    const request = Promise.withResolvers()
    pending.set(id, request)
    if (source) openFrame({ id, value, source }).catch(close)
    else worker.postMessage({ id, method, value })
    return request.promise
  }
  async function openFrame(message) {
    const url = new URL('/__vite.html', location.href)
    let saved
    if (offlineVite) {
      // navigator.onLine can remain true when the editor host is down.
      const online = navigator.onLine && await fetch(url, {
        method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(2500),
      }).then(response => response.ok, () => false)
      if (!online) saved = await offlineVite()
    }
    if (failure) return
    const token = saved ?? crypto.randomUUID()
    url.hostname = 'vite-' + token + '.' + url.hostname
    frame.hidden = true
    frame.allow = 'cross-origin-isolated'
    frame.src = url.href
    frame.onload = () => frame.contentWindow.postMessage({ ...message, token }, url.origin, [port2, disk])
    if (token === saved) {
      // A browser may evict just the sandbox origin. A failed iframe load
      // does not raise an error on the parent or answer the control port.
      startup = setTimeout(() => close(Error('Vite cache unavailable. Reopen this session online.')), 10000)
    }
    document.body.append(frame)
  }
  return {
    ready: (assets ??= loadAssets().catch(error => { assets = undefined; throw error }))
      .then(({ source, ...resources }) => call('start', { root, base, options, ...resources }, source)),
    close,
    change: files => call('change', files),
    build: input => call('build', input),
    connect: port => worker.postMessage({ method: 'connect', value: port }, [port]),
    request: input => call('request', typeof input === 'string' ? { url: input } : input),
  }
}
