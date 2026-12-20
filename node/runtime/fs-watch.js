import { EventEmitter } from '../polyfills/events.js'
import path from '../polyfills/path.js'

// Changes arrive on the filesystem's existing process-local MessagePort.
export function installWatch(fs, port, checkIdle) {
  const subscriptions = new Map()
  port.onmessage = ({ data }) => {
    if (!data.file) return
    let matched = false
    for (const listener of subscriptions.keys()) {
      if (listener(data.file, data.event)) matched = true
    }
    if (matched && /\.(html|css|js|xml|properties)$/.test(data.file)) postMessage({ assetChanged: data.file })
  }
  fs.watch = (filename, options = {}, callback) => {
    if (typeof options === 'function') { callback = options; options = {} }
    const root = path.resolve(filename)
    const directory = fs.statSync(root).isDirectory()
    const watcher = new EventEmitter()
    if (callback) watcher.on('change', callback)
    const notify = (file, event) => {
      if (file !== root && !(directory && file.startsWith(root === '/' ? root : root + '/'))) return
      const name = file === root ? path.basename(file) : path.relative(root, file)
      if (!options.recursive && name.includes('/')) return
      watcher.emit('change', event, options.encoding === 'buffer' ? Buffer.from(name) : name)
      return true
    }
    watcher.ref = () => {
      if (subscriptions.has(notify)) subscriptions.set(notify, true)
      return watcher
    }
    watcher.unref = () => {
      if (subscriptions.has(notify)) subscriptions.set(notify, false)
      checkIdle()
      return watcher
    }
    watcher.close = () => {
      if (!subscriptions.delete(notify)) return
      if (!subscriptions.size) {
        port.postMessage({ subscribe: false })
        postMessage({ watching: false })
      }
      options.signal?.removeEventListener('abort', watcher.close)
      watcher.emit('close')
      checkIdle()
    }
    if (!subscriptions.size) {
      port.postMessage({ subscribe: true })
      postMessage({ watching: true })
    }
    subscriptions.set(notify, options.persistent !== false)
    if (options.signal?.aborted) queueMicrotask(watcher.close)
    else options.signal?.addEventListener('abort', watcher.close, { once: true })
    return watcher
  }
  fs.promises.watch = (filename, options = {}) => {
    const queue = [], pending = []
    let closed = false
    const watcher = fs.watch(filename, options, (eventType, filename) => {
      const result = { value: { eventType, filename }, done: false }
      if (pending.length) pending.shift().resolve(result)
      else queue.push(result)
    })
    watcher.on('close', () => {
      closed = true
      for (const waiter of pending.splice(0)) finish(waiter)
    })
    function finish(waiter) {
      if (options.signal?.aborted) waiter.reject(new DOMException('Aborted', 'AbortError'))
      else waiter.resolve({ done: true })
    }
    return {
      [Symbol.asyncIterator]() { return this },
      async return() { watcher.close(); return { done: true } },
      next() {
        if (queue.length) return Promise.resolve(queue.shift())
        const waiter = Promise.withResolvers()
        if (closed) finish(waiter)
        else pending.push(waiter)
        return waiter.promise
      },
    }
  }
  return () => {
    for (const referenced of subscriptions.values()) if (referenced) return true
    return false
  }
}
