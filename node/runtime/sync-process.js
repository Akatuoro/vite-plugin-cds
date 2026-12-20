import { signalName, numbers } from './signals.js'

// The supervisor owns this mailbox. Opaque workers can receive shared memory
// but cannot send it back. Only one call per worker can block at a time.
const READY = 0, PID = 1, STATUS = 2, SIGNAL = 3, ERROR = 4, FD = 5, LENGTH = 6
const errors = [null, 'ETIMEDOUT', 'ENOBUFS']

export function createMailbox() {
  const size = 7 * Int32Array.BYTES_PER_ELEMENT
  const buffer = new SharedArrayBuffer(size + 65536)
  return { state: new Int32Array(buffer, 0, 7), bytes: new Uint8Array(buffer, size) }
}

// Pull output in chunks so maxBuffer doesn't determine the size of the
// shared allocation. The editor never waits for the caller to read a chunk.
export function waitForExit({ state, bytes }, port) {
  const output = [null, [], []]
  for (;;) {
    while (!Atomics.load(state, READY)) Atomics.wait(state, READY, 0)
    const fd = state[FD]
    if (!fd) break
    output[fd].push(bytes.slice(0, state[LENGTH]))
    Atomics.store(state, READY, 0)
    port.postMessage(null)
  }
  port.close()
  const result = {
    pid: state[PID], status: state[SIGNAL] ? null : state[STATUS],
    signal: state[SIGNAL] ? signalName(state[SIGNAL]) : null,
    error: errors[state[ERROR]], output,
  }
  Atomics.store(state, READY, 0)
  return result
}

export function syncControl({ state, bytes }, port, { timeout, maxBuffer, ignore }, kill) {
  const chunks = []
  const sizes = [0, 0, 0]
  const timer = timeout && setTimeout(() => abort('ETIMEDOUT'), timeout)
  function abort(code) {
    state[ERROR] = errors.indexOf(code)
    kill()
  }
  let index = 0, offset = 0
  function send() {
    const next = chunks[index]
    if (next) {
      const part = next.chunk.subarray(offset, offset + bytes.length)
      bytes.set(part)
      state[FD] = next.fd
      state[LENGTH] = part.length
      offset += part.length
      if (offset === next.chunk.length) { index++; offset = 0 }
    } else {
      state[FD] = 0
      port.close()
    }
    Atomics.store(state, READY, 1)
    Atomics.notify(state, READY)
  }
  state[ERROR] = 0
  return {
    postMessage({ pid, fd, chunk, ready, code, signal }) {
      if (pid) state[PID] = pid
      else if (fd) {
        if (ignore[fd]) return
        const data = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
        const part = data.subarray(0, maxBuffer - sizes[fd])
        if (part.length) chunks.push({ fd, chunk: part })
        sizes[fd] += part.length
        if (part.length < data.length) abort('ENOBUFS')
      } else if (!ready) {
        clearTimeout(timer)
        state[STATUS] = code
        state[SIGNAL] = numbers[signal] ?? 0
        port.onmessage = send
        send()
      }
    },
  }
}
