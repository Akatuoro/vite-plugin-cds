// Keep links self-contained. Bound both URL size and inflated, untrusted input.
const maxFragment = 64000
const maxBytes = 2 ** 21

function encode(bytes) {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function decode(value) {
  if (!/^[\w-]*$/.test(value)) throw Error('Invalid project encoding')
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
}

export function validateCommand(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2048 || /[\p{Cc}\p{Bidi_Control}]/u.test(command)) {
    throw Error('Invalid run command.')
  }
}

function validateSnapshot(entries, command) {
  validateCommand(command)
  if (!Array.isArray(entries) || entries.length > 2000) throw Error('Invalid project file count')
  validatePaths(entries.map(([name]) => name))
  for (const [name, content] of entries) {
    if (name.endsWith('/') !== (content === null)) throw Error('Invalid project path')
  }
}

export async function projectHash({ files, active, command }) {
  const entries = [...files].map(([name, data]) => [name, data instanceof Uint8Array ? { bytes: encode(data) } : data])
  validateSnapshot(entries, command)
  const json = JSON.stringify({ entries, active, command })
  const blob = new Blob([json])
  if (blob.size > maxBytes) throw Error('Project exceeds 2 MiB. Select fewer files.')
  const compressed = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  const hash = '#project=v1.' + encode(new Uint8Array(compressed))
  if (hash.length > maxFragment) throw Error('Link exceeds 64,000 characters. Select fewer files.')
  return hash
}

export async function readHash(hash) {
  if (!hash.startsWith('#project=v1.') || hash.length > maxFragment) throw Error('Unsupported project link')
  const stream = new Blob([decode(hash.slice('#project=v1.'.length))]).stream()
  const reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) {
      await reader.cancel()
      throw Error('Project exceeds 2 MiB')
    }
    chunks.push(value)
  }
  const { entries, active, command } = await new Response(new Blob(chunks)).json()
  validateSnapshot(entries, command)
  const files = new Map()
  for (const [name, content] of entries) {
    if (content === null || typeof content === 'string') files.set(name, content)
    else if (typeof content?.bytes === 'string') files.set(name, decode(content.bytes))
    else throw Error('Invalid file contents')
  }
  return { files, active: files.has(active) ? active : undefined, command }
}

// Checkpoints are immutable. Opening one always starts a separate working copy.
export async function checkpoints(action, key, snapshot) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('node-playground-checkpoints', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('snapshots')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', action === 'get' || action === 'list' ? 'readonly' : 'readwrite')
      const store = tx.objectStore('snapshots')
      const request = action === 'list' ? store.getAllKeys() : action === 'save' ? store.add(snapshot, key) : store[action](key)
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}

export function validatePaths(names) {
  const paths = new Set()
  for (const name of names) {
    if (typeof name !== 'string' || /[\\\p{Cc}\p{Bidi_Control}]/u.test(name)) throw Error('Invalid project path')
    const path = name.replace(/\/$/, '')
    const parts = path.split('/')
    if (path.length > 1024 || parts.length > 64 || parts.some(p =>
      ['', '.', '..', '.git', '.cache', '.npm', 'node_modules', '__proto__'].includes(p))) throw Error('Invalid project path')
    if (paths.has(path)) throw Error('Conflicting project paths')
    paths.add(path)
  }
  // An entry represents a file or an empty directory, never a parent.
  for (const path of paths) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (paths.has(path.slice(0, i))) throw Error('Conflicting project paths')
    }
  }
}
