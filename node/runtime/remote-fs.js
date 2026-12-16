import fs, { cacheable, stats } from '../polyfills/fs/index.js'

// Each sandbox has a private reply buffer. The runtime never waits for a reader.
// File descriptors stay process-local and use these operations for their I/O.
const READY = 0, REVISION = 1, LENGTH = 2, TYPE = 3
const headerBytes = 4 * Int32Array.BYTES_PER_ELEMENT
const JSON_DATA = 1, TEXT = 2, BINARY = 3, ERROR = 4

export function serveFilesystem(bundles, changed) {
  const clients = new Map()
  fs.onChange = revision => {
    for (const { state } of clients.values()) Atomics.store(state, REVISION, revision)
    changed()
  }
  const encoder = new TextEncoder()
  return (pid, port) => {
    if (!port) {
      clients.get(pid)?.port.close()
      clients.delete(pid)
      return
    }
    const buffer = new SharedArrayBuffer(headerBytes + 256 * 1024)
    const state = new Int32Array(buffer, 0, 4)
    const bytes = new Uint8Array(buffer, headerBytes)
    state[REVISION] = fs.revision
    clients.set(pid, { port, state })
    // A null request fetches the next chunk without repeating the operation.
    let remaining
    port.onmessage = ({ data }) => {
      try {
        if (data !== null) {
          const value = fs.invoke(...data)
          if (ArrayBuffer.isView(value)) {
            state[TYPE] = BINARY
            remaining = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          } else {
            const text = typeof value === 'string'
            state[TYPE] = text ? TEXT : JSON_DATA
            remaining = encoder.encode(text ? value : JSON.stringify(value))
          }
          state[LENGTH] = remaining.length
        } else if (!remaining) throw Error('No pending filesystem response')
      } catch (error) {
        state[TYPE] = ERROR
        remaining = encoder.encode(JSON.stringify({ message: error.message, ...error }))
        state[LENGTH] = remaining.length
      }
      bytes.set(remaining.subarray(0, bytes.length))
      remaining = remaining.length > bytes.length ? remaining.subarray(bytes.length) : undefined
      Atomics.store(state, READY, 1)
      Atomics.notify(state, READY)
    }
    port.postMessage({ buffer, bundles })
  }
}

export async function connectFilesystem(port) {
  const { buffer, bundles } = await new Promise((resolve, reject) => {
    port.onmessage = e => resolve(e.data)
    port.onmessageerror = () => reject(Error('This browser cannot share memory with the Node sandbox. Try Chromium.'))
  })
  const state = new Int32Array(buffer, 0, 4)
  const bytes = new Uint8Array(buffer, headerBytes)
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const remote = { invoke, get revision() { return Atomics.load(state, REVISION) } }

  function receive(message) {
    Atomics.store(state, READY, 0)
    port.postMessage(message)
    if (Atomics.wait(state, READY, 0, 10000) === 'timed-out') {
      port.close()
      throw Error('Filesystem request timed out')
    }
  }

  function request(root, name, args) {
    receive([root, name, args])
    const length = state[LENGTH], type = state[TYPE]
    const data = new Uint8Array(length)
    for (let offset = 0; offset < length; offset += bytes.length) {
      if (offset) receive(null)
      data.set(bytes.subarray(0, length - offset), offset)
    }
    if (type === BINARY) return data
    const text = decoder.decode(data)
    if (type === TEXT) return text
    const result = text ? JSON.parse(text) : undefined
    if (type === ERROR) throw Object.assign(Error(result.message), result)
    return result
  }

  const cache = new Map()
  let revision = remote.revision, cachedBytes = 0
  function invoke(root, name, args) {
    if (!cacheable.has(name)) {
      const value = request(root, name, args)
      return name === 'readdirSync' && args[1]?.withFileTypes ? value.map(stats) : value
    }
    // Bound the cache even when a server only reads and the revision stays fixed.
    if (revision !== remote.revision || cache.size >= 4096 || cachedBytes >= 8 * 1024 * 1024) {
      cache.clear()
      cachedBytes = 0
      revision = remote.revision
    }
    const key = name + JSON.stringify(args)
    let value = cache.get(key)
    if (!cache.has(key)) {
      value = request(root, name, args)
      const size = typeof value === 'string' ? value.length * 2 : value?.byteLength ?? 0
      if (size > bytes.length) return value
      cachedBytes += size
      cache.set(key, value)
    }
    if (value && (name === 'statSync' || name === 'lstatSync')) return stats({ ...value })
    return value instanceof Uint8Array ? value.slice() : value
  }

  return { remote, bundles }
}
