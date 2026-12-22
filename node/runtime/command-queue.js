// Only one shell command owns the worker at a time. A command chain can
// launch several jobs, all sharing the same interruption signal.
export function createCommandQueue(worker, { execute, onFiles, onHome, onDispose }) {
  let queue = Promise.resolve()
  let pending
  let failure
  let files = Object.create(null)
  const binary = new Set()

  function snapshot(data) {
    if (data.files) {
      files = Object.create(null)
      binary.clear()
    }
    for (const [name, value] of Object.entries(data.files ?? data.updates)) {
      files[name] = value
      if (value instanceof Uint8Array) binary.add(name)
      else binary.delete(name)
    }
    // Callers can edit their own snapshot, including its binary contents.
    const result = { ...files }
    for (const name of binary) result[name] = files[name].slice()
    return result
  }

  function dispose(error) {
    if (failure) return
    failure = error
    pending?.reject(failure)
    worker.onmessage = worker.onerror = null
    files = undefined
    binary.clear()
    onDispose()
    pending?.controller.abort(error)
    pending = undefined
    worker.terminate()
  }
  worker.onerror = event => dispose(Error(event.message || 'Runtime worker stopped'))
  worker.onmessage = async ({ data }) => {
    if (data.home) onHome?.(data.home, Boolean(data.changed))
    delete data.home
    if (data.files || data.updates) {
      data.files = snapshot(data)
      delete data.updates
    }
    if (data.changed) {
      if (data.files) onFiles?.(data.files)
      return
    }
    if (!data.execute) {
      pending.resolve(pending.controller.signal.aborted ? { files: data.files, cwd: data.cwd, bins: data.bins, text: '^C', failed: true } : data)
      pending = undefined
      return
    }
    try {
      data.reply.postMessage(await execute(data.execute, pending.controller.signal))
    } catch (error) {
      data.reply.postMessage({ text: error.message, failed: true })
    } finally {
      data.reply.close()
    }
  }

  function enqueue(message) {
    const result = queue.then(() => {
      if (failure) throw failure
      worker.postMessage(message)
      pending = { ...Promise.withResolvers(), controller: new AbortController() }
      return pending.promise
    })
    // Report a failed send to its caller without skipping subsequent commands.
    queue = result.then(() => {}, () => {})
    return result
  }

  function interrupt() {
    if (!pending) return
    worker.postMessage({ interrupt: true })
    pending.controller.abort(Error('Interrupted'))
  }

  return { enqueue, interrupt, dispose: () => dispose(Error('Runtime disposed')) }
}
