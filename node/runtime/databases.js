export function databaseClient(port, name, pid, onClose) {
  let seq = 0, closed = false
  const pending = new Map()
  function close(reason = 'Database closed') {
    if (closed) return
    closed = true
    port.close()
    for (const task of pending.values()) task.reject(Error(reason))
    pending.clear()
    onClose(client)
  }
  port.onmessage = ({ data: { id, result, error, closed } }) => {
    if (closed) return close(error)
    const task = pending.get(id)
    if (!task) return
    if (error) task.reject(Error(error))
    else task.resolve(result)
  }
  async function send(request) {
    if (closed) throw Error('Database closed')
    const id = ++seq
    const task = Promise.withResolvers()
    pending.set(id, task)
    const timer = setTimeout(() => task.reject(Error('Database is not responding.')), 8000)
    try {
      port.postMessage({ ...request, id })
      return await task.promise
    } finally {
      clearTimeout(timer)
      pending.delete(id)
    }
  }
  const client = {
    name, pid, close,
    query: (sql, bind) => send({ sql, bind }),
    export: () => send({ exportFile: true }),
  }
  return client
}

// Project files are opened as private, editable copies in a separate worker.
// They are never substituted for a live application's connection.
export function openDatabaseFile(sqlite, bytes, onClose) {
  const worker = new Worker(new URL('./database-worker.js', import.meta.url), { type: 'module' })
  const { port1, port2 } = new MessageChannel()
  const client = databaseClient(port1, ':memory:', null, current => {
    worker.terminate()
    onClose(current)
  })
  worker.onerror = event => client.close(event.message)
  worker.postMessage({ sqlite, bytes }, [port2])
  return client
}
