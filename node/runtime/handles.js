import { bindTask } from '../polyfills/async_hooks.js'

// Timeout and interval handles share the browser's numeric ID space. Keep
// unreferenced timers scheduled without letting them retain a process.
export function timers(onIdle) {
  const handles = new Map()
  const schedule = globalThis.setTimeout.bind(globalThis)
  const repeat = globalThis.setInterval.bind(globalThis)
  const cancel = globalThis.clearTimeout.bind(globalThis)

  function clear(handle) {
    const id = Number(handle)
    cancel(id)
    const current = handles.get(id)
    if (!current) return
    handles.delete(id)
    current.finished.resolve()
    onIdle()
  }

  function start(repeating, callback, delay = 0, ...args) {
    const finished = Promise.withResolvers()
    let referenced = true
    const id = (repeating ? repeat : schedule)(bindTask(() => {
      if (!repeating) clear(id)
      callback(...args)
    }), delay)
    const handle = {
      ref() { referenced = true; return this },
      unref() { referenced = false; onIdle(); return this },
      hasRef() { return referenced },
      valueOf() { return id },
    }
    handles.set(id, { handle, finished, repeating, delay })
    return handle
  }

  return {
    api: {
      setTimeout: start.bind(null, false), setInterval: start.bind(null, true),
      setImmediate: (fn, ...args) => start(false, fn, 0, ...args),
      clearTimeout: clear, clearInterval: clear, clearImmediate: clear,
    },
    get active() {
      for (const { handle } of handles.values()) if (handle.hasRef()) return true
      return false
    },
    // A referenced timeout can be the only thing keeping a foreground
    // command alive between retries. Intervals and watchers are persistent.
    nextTimeout(watching) {
      const tasks = []
      for (const { finished, repeating, delay, handle } of handles.values()) {
        if (watching) {
          if (!repeating && delay <= 1000) tasks.push(finished.promise)
        } else if (handle.hasRef()) {
          if (repeating) return
          tasks.push(finished.promise)
        }
      }
      if (tasks.length) return Promise.race(tasks)
    },
  }
}
