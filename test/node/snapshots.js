import { validatePaths } from '../../node/runtime/project-paths.js'
export { validatePaths }
import { requests } from './requests.js'

// Keep links self-contained. Bound both URL size and inflated, untrusted input.
const maxFragment = 64000
const maxBytes = 2 ** 21

export function encode(bytes) {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decode(value) {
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
  if (entries.some(entry => !Array.isArray(entry) || entry.length !== 2)) throw Error('Invalid project entry')
  validatePaths(entries.map(([name]) => name))
  for (const [name, content] of entries) {
    if (name.endsWith('/') !== (content === null)) throw Error('Invalid project path')
  }
}

export function bugReport(report) {
  if (report === undefined) return
  if (!report || typeof report !== 'object') throw Error('Invalid bug report.')
  const { title, expected, observed, request, status, exitCode, installOnce } = report
  for (const [value, limit] of [[title, 140], [expected, 2048], [observed, 4096], [request, 16384]]) {
    if (typeof value !== 'string' || value.length > limit || /[\0\p{Bidi_Control}]/u.test(value)) throw Error('Invalid bug report.')
  }
  if (!title.trim()) throw Error('Give the report a title.')
  if (status !== undefined && (!request || !Number.isInteger(status) || status < 100 || status > 599)) {
    throw Error('Enter an expected HTTP status between 100 and 599.')
  }
  if (exitCode !== undefined && (request || !Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)) {
    throw Error('Enter an expected command exit code between 0 and 255.')
  }
  if (request && requests(request).length !== 1) throw Error('Choose a single request to reproduce the bug.')
  const result = { title, expected, observed, request }
  if (installOnce !== undefined) {
    if (typeof installOnce !== 'boolean') throw Error('Invalid npm setup option.')
    result.installOnce = installOnce
  }
  if (status !== undefined) result.status = status
  if (exitCode !== undefined) result.exitCode = exitCode
  return result
}

function serialize({ files, active, command, report }, attachment) {
  const entries = [...files].map(([name, data]) => [name, data instanceof Uint8Array ? { bytes: encode(data) } : data])
  validateSnapshot(entries, command)
  const json = JSON.stringify({ ...attachment, command, report: bugReport(report), active: files.has(active) ? active : undefined, entries })
  const blob = new Blob([json], { type: 'application/json' })
  if (blob.size > maxBytes) throw Error('Project exceeds 2 MiB. Select fewer files.')
  return blob
}

export function reportFile(project, openWith) {
  if (!project.report) throw Error('Expected a bug report')
  return serialize(project, { format: 'node-playground-report-v1', openWith })
}

export async function readReport(file) {
  if (file.size > maxBytes) throw Error('Report exceeds 2 MiB.')
  const source = await file.text()
  let data
  try { data = JSON.parse(source) } catch { throw Error('Invalid JSON file.') }
  if (data?.format !== 'node-playground-report-v1' || !data.report) throw Error('Choose a Node Playground report file.')
  // openWith is a hint for readers. Never navigate to an address from a file.
  return { source, project: parseProject(data) }
}

export async function projectHash(project) {
  const blob = serialize(project)
  const compressed = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  const hash = '#project=v1.' + encode(new Uint8Array(compressed))
  if (hash.length > maxFragment) throw Error('Link exceeds 64,000 characters. ' +
    (project.report ? 'Download the JSON report or select fewer files.' : 'Select fewer files.'))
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
  return parseProject(await new Response(new Blob(chunks)).json())
}

function parseProject({ entries, active, command, report }) {
  validateSnapshot(entries, command)
  const files = new Map()
  for (const [name, content] of entries) {
    if (content === null || typeof content === 'string') files.set(name, content)
    else if (typeof content?.bytes === 'string') files.set(name, decode(content.bytes))
    else throw Error('Invalid file contents')
  }
  const project = { files, active: files.has(active) ? active : undefined, command }
  if (report !== undefined) project.report = bugReport(report)
  return project
}

// Preserve links to the original, unscoped full-file snapshots.
export async function legacyCheckpoints(action, key) {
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
      const request = action === 'list' ? store.getAllKeys() : store[action](key)
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally { db.close() }
}
