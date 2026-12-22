// Runs in the worker which owns the SQLite connection. Never send a WASM
// pointer, application handle or executable callback to the editor.
function query(sqlite3, db, sql, bind) {
  const { capi } = sqlite3
  const columns = [], rows = []
  const start = performance.now()
  const before = db.changes(true)
  let more = false, size = 0
  capi.sqlite3_progress_handler(db.pointer, 10000, () => Number(performance.now() - start > 3000), 0)
  try {
    db.exec({
      sql, bind, rowMode: 'array', columnNames: columns,
      callback(row) {
        for (const cell of row) size += typeof cell === 'string' ? cell.length * 2 : cell?.byteLength ?? 8
        if (rows.length >= 100 || size > 1024 * 1024) {
          more = true
          return false
        }
        rows.push(row)
      },
    })
    return { columns, rows, more, changes: db.changes(true) - before, elapsed: Math.round(performance.now() - start) }
  } finally {
    capi.sqlite3_progress_handler(db.pointer, 0, 0, 0)
  }
}

export function inspectDatabase(sqlite3, db, port) {
  port.onmessage = ({ data: { id, sql, bind, exportFile } }) => {
    try {
      const result = exportFile
        ? sqlite3.capi.sqlite3_js_db_export(db.pointer)
        : query(sqlite3, db, sql, bind)
      port.postMessage({ id, result }, exportFile ? [result.buffer] : [])
    } catch (error) {
      port.postMessage({ id, error: error.message })
    }
  }
  return () => {
    port.postMessage({ closed: true })
    port.close()
  }
}

function loadBytes(sqlite3, db, bytes) {
  const { wasm, capi } = sqlite3
  if (bytes.length) {
    if (!(bytes instanceof Uint8Array)) throw Error('Expected a SQLite database file.')
    const ptr = wasm.allocFromTypedArray(bytes)
    const flags = capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE
    const code = capi.sqlite3_deserialize(db.pointer, 'main', ptr, bytes.length, bytes.length, flags)
    if (code) throw Error('Cannot open this SQLite database.')
  }
}

// WASM's own filesystem is private to the process. For project filenames,
// load a SQLite image and publish committed changes to the shared filesystem.
// SQLite forbids re-entering the connection from a commit hook.
export function attachFile(sqlite3, db, file) {
  const { capi } = sqlite3
  loadBytes(sqlite3, db, file.bytes)
  let dirty = false, queued = false
  function flush() {
    if (!dirty || !db.pointer || !capi.sqlite3_get_autocommit(db.pointer)) return
    file.write(capi.sqlite3_js_db_export(db.pointer))
    dirty = false
  }
  function schedule() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      try { flush() } catch (error) { console.error(error.message) }
    })
  }
  capi.sqlite3_commit_hook(db.pointer, () => {
    dirty = true
    schedule()
    return 0
  }, 0)
  capi.sqlite3_rollback_hook(db.pointer, schedule, 0)
  return () => {
    if (!capi.sqlite3_get_autocommit(db.pointer)) db.exec('ROLLBACK')
    flush()
  }
}

export function openFile(sqlite3, bytes, port) {
  const db = new sqlite3.oo1.DB(':memory:')
  loadBytes(sqlite3, db, bytes)
  inspectDatabase(sqlite3, db, port)
}
