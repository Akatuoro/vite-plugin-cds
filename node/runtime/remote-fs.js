import fs, { cacheable, stats } from '../polyfills/fs/index.js'
import { inProject, projectRoot } from './project-paths.js'

// Each sandbox has a private reply buffer. The runtime never waits for a reader.
// File descriptors stay process-local and use these operations for their I/O.
const READY = 0, REVISION = 1, LENGTH = 2, TYPE = 3
const headerBytes = 4 * Int32Array.BYTES_PER_ELEMENT
const JSON_DATA = 1, TEXT = 2, BINARY = 3, ERROR = 4

export function serveFilesystem(mounts, changed, compileRequire) {
  const clients = new Map()
  fs.onChange = (revision, file, target, event, resolved) => {
    for (const { state, port, isolated, subscribed } of clients.values()) {
      if (isolated) port.postMessage({ revision })
      else Atomics.store(state, REVISION, revision)
      if (subscribed) {
        port.postMessage({ file, event })
        if (target) port.postMessage({ file: target, event })
      }
    }
    changed(resolved ?? file, event)
    // A checkout moves a staged tree from outside the workspace into it.
    if (target) changed(target, event)
  }
  const encoder = new TextEncoder()
  return (pid, port, isolated = false) => {
    if (!port) {
      clients.get(pid)?.port.close()
      clients.delete(pid)
      return
    }
    const buffer = new SharedArrayBuffer(headerBytes + 256 * 1024)
    const state = new Int32Array(buffer, 0, 4)
    const bytes = new Uint8Array(buffer, headerBytes)
    state[REVISION] = fs.revision
    const client = { port, state, isolated }
    clients.set(pid, client)
    // A null request fetches the next chunk without repeating the operation.
    let remaining
    port.onmessage = async ({ data }) => {
      if (!isolated && typeof data?.subscribe === 'boolean') {
        client.subscribed = data.subscribe
        return
      }
      try {
        if (data !== null) {
          if (isolated) {
            const [root, name, args] = data
            if (root !== projectRoot || !(cacheable.has(name) || name === 'accessSync' || name === 'readdirSync') ||
                !Array.isArray(args) || typeof args[0] !== 'string' || !inProject(args[0])) throw Error('Expected a project read')
          }
          // A synchronous require can reuse this process's chunked reply buffer.
          const value = !isolated && data.compileRequire
            ? await compileRequire(data.compileRequire)
            : fs.invoke(...data)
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
      const part = remaining.subarray(0, bytes.length)
      remaining = remaining.length > bytes.length ? remaining.subarray(bytes.length) : undefined
      if (isolated) {
        const chunk = part.slice()
        return port.postMessage({ type: state[TYPE], length: state[LENGTH], chunk }, [chunk.buffer])
      }
      bytes.set(part)
      Atomics.store(state, READY, 1)
      Atomics.notify(state, READY)
    }
    port.postMessage(isolated ? { size: buffer.byteLength, revision: fs.revision } : { buffer, mounts })
  }
}

export async function connectFilesystem(port) {
  const { buffer, mounts } = await new Promise((resolve, reject) => {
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

  function request(message) {
    receive(message)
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
      const value = request([root, name, args])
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
      value = request([root, name, args])
      const size = typeof value === 'string' ? value.length * 2 : value?.byteLength ?? 0
      if (size > bytes.length) return value
      cachedBytes += size
      cache.set(key, value)
    }
    if (value && (name === 'statSync' || name === 'lstatSync')) return stats({ ...value })
    return value instanceof Uint8Array ? value.slice() : value
  }

  return { remote, mounts, compileRequire: source => request({ compileRequire: source }) }
}
