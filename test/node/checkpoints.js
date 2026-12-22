import { completed } from './storage.js'
import { legacyCheckpoints } from './snapshots.js'

let worker
function git(data) {
  worker ??= new Worker(new URL('./checkpoint-worker.js', import.meta.url), { type: 'module' })
  const instance = worker
  const { port1, port2 } = new MessageChannel()
  const task = Promise.withResolvers()
  const failed = event => {
    if (worker === instance) worker = undefined
    task.reject(Error(event.message || 'Could not load Git'))
  }
  instance.addEventListener('error', failed)
  port1.onmessage = ({ data }) => data.error ? task.reject(Error(data.error)) : task.resolve(data.result)
  instance.postMessage(data, [port2])
  return task.promise.finally(() => {
    instance.removeEventListener('error', failed)
    port1.close()
  })
}

async function read(request) {
  await completed(request.transaction)
  return request.result
}

function equal(a, b) {
  return a === b || (a instanceof Uint8Array && b instanceof Uint8Array &&
    a.length === b.length && a.every((byte, i) => byte === b[i]))
}

export function differences(a, b) {
  return [...new Set([...a.keys(), ...b.keys()])].filter(path => !equal(a.get(path), b.get(path)))
}

export function title(point) {
  return point.name || (point.draft ? 'Draft · ' : '') + point.label
}

// Persist the cursor and files together. Never replace unseen changes from a
// second tab that still has the same local workspace open.
async function switchWorkspace(db, snapshot, next, forward) {
  const tx = db.transaction(['heads', 'files'], 'readwrite')
  const store = tx.objectStore('files')
  const keys = store.getAllKeys()
  const values = store.getAll()
  let stale = false
  values.onsuccess = () => {
    stale = keys.result.length !== snapshot.files.size ||
      keys.result.some((key, i) => !equal(values.result[i], snapshot.files.get(key)))
    if (stale) return
    tx.objectStore('heads').put({ id: next.id, forward }, 'local')
    for (const name of differences(snapshot.files, next.files)) {
      if (next.files.has(name)) store.put(next.files.get(name), name)
      else store.delete(name)
    }
  }
  await completed(tx)
  if (stale) throw Error('Saved files changed in another tab. Reload before switching checkpoints.')
}

export async function projectKey(params, hash) {
  if (params.has('github') || params.has('gist')) {
    return JSON.stringify(['github', 'gist', 'ref', 'path'].map(key => params.get(key)))
  }
  if (params.has('checkpoint') && !params.has('embed')) return 'copy:' + params.get('checkpoint')
  // Don't duplicate a shared project's source in every history record.
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hash))
  return 'link:' + btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

export async function loadCheckpoint(db, id) {
  if (id.startsWith('[')) return legacyCheckpoints('get', id)
  const tx = db.transaction(['points', 'trees', 'objects'])
  const point = tx.objectStore('points').get(id)
  const tree = tx.objectStore('trees').get(id)
  const objects = new Map()
  tree.onsuccess = () => {
    for (const oid of tree.result?.objects ?? []) {
      const file = tx.objectStore('objects').get(oid)
      file.onsuccess = () => objects.set(oid, file.result)
    }
  }
  await completed(tx)
  if (!point.result || !tree.result) throw Error('This checkpoint is no longer available.')
  const files = await git({ id, objects, folders: tree.result.folders })
  return { ...point.result, files }
}

// One cursor per working copy. A link always starts from its original source,
// while the regular workspace resumes its last selection plus autosaved edits.
export async function openHistory(db, project, initial) {
  const local = project === 'local'
  const points = new Map()
  const changes = new Set()
  let current = initial
  let forward = []
  async function refresh() {
    const list = await read(db.transaction('points').objectStore('points').index('project').getAll(project))
    points.clear()
    for (const point of list.sort((a, b) => a.time - b.time)) points.set(point.id, point)
  }
  await refresh()
  const cursor = await read(db.transaction('heads').objectStore('heads').get(project))
  if (points.has(cursor?.id)) {
    const saved = await loadCheckpoint(db, cursor.id)
    const changed = differences(saved.files, initial.files)
    if (local || !changed.length && saved.command === initial.command) {
      current = saved
      forward = cursor.forward
      for (const path of changed) changes.add(path)
    }
  }

  function observe(entries) {
    for (const [path, content] of entries) {
      if (equal(content, current.files.get(path))) changes.delete(path)
      else changes.add(path)
    }
  }

  function reconcile(snapshot) {
    changes.clear()
    for (const path of differences(current.files, snapshot.files)) changes.add(path)
  }

  function autoLabel(snapshot, [first, ...others], draft) {
    let label = 'Initial project'
    if (current.id) {
      if (!first) label = current.command === snapshot.command ? 'Checkpoint' : 'Run command'
      else if (others.length) label = first + ' + ' + others.length
      else if (!snapshot.files.has(first)) label = 'Deleted ' + first
      else if (!current.files.has(first)) label = 'Added ' + first
      else label = first
    }
    const used = new Set([...points.values()].filter(point => point.draft === draft).map(point => point.label))
    let unique = label
    for (let suffix = 2; used.has(unique); suffix++) unique = label + ' · ' + suffix
    return unique
  }

  async function create(snapshot, name = '', draft = false) {
    const changed = differences(current.files, snapshot.files)
    // Materialize the opening state only once the user starts using history.
    if (!current.id && (changed.length || current.custom !== snapshot.custom)) await create(current)
    const label = autoLabel(snapshot, changed, draft)
    const parent = current.id
    const { files, active, command, selection, custom } = snapshot
    const { id, objects, folders } = await git({ files, parent, label })
    const point = { id, project, parent, name, label, active, command, custom, selection, draft, time: Date.now() }
    const tx = db.transaction(['points', 'trees', 'objects', 'heads'], 'readwrite')
    tx.objectStore('points').add(point)
    tx.objectStore('trees').add({ objects: [...objects.keys()], folders }, id)
    for (const [oid, bytes] of objects) tx.objectStore('objects').put(bytes, oid)
    if (local || !parent) tx.objectStore('heads').put({ id, forward: [] }, project)
    await completed(tx)
    current = { ...point, files }
    changes.clear()
    forward = []
    points.set(id, point)
    return id
  }

  async function switchTo(id, snapshot) {
    // Capture a draft only when content actually changed, including terminal
    // writes that arrived while the checkpoint menu was open.
    if (!current.id) await create(current)
    const previous = current.id
    if (differences(current.files, snapshot.files).length || current.custom !== snapshot.custom) {
      await create(snapshot, '', true)
    }
    id ??= previous
    if (id === current.id) return
    if (!points.has(id)) throw Error('Checkpoint unavailable. Reopen history.')
    const next = await loadCheckpoint(db, id)
    const trail = []
    for (let point = current; point && point.id !== id; point = points.get(point.parent)) {
      trail.push(point.id)
    }
    const future = points.get(trail.at(-1))?.parent === id ? [...trail.reverse(), ...forward]
      : forward.includes(id) ? forward.slice(forward.indexOf(id) + 1) : []
    if (local) await switchWorkspace(db, snapshot, next, future)
    forward = future
    current = next
    changes.clear()
    return next
  }

  async function rename(id, name) {
    const point = { ...points.get(id), name: name.trim() }
    const tx = db.transaction('points', 'readwrite')
    tx.objectStore('points').put(point)
    await completed(tx)
    points.set(id, point)
  }

  async function remove(id, snapshot) {
    if (id.startsWith('[')) return legacyCheckpoints('delete', id)
    const point = points.get(id)
    if (!point) throw Error('Checkpoint unavailable. Reopen history.')
    const tx = db.transaction(['points', 'objects', 'trees', 'heads'], 'readwrite')
    const metadata = tx.objectStore('points')
    const trees = tx.objectStore('trees')
    metadata.delete(id)
    for (const child of points.values()) {
      if (child.parent === id) metadata.put({ ...child, parent: point.parent })
    }
    const tree = trees.get(id)
    trees.delete(id)
    tree.onsuccess = () => {
      for (const oid of tree.result?.objects ?? []) {
        const used = trees.index('objects').count(oid)
        used.onsuccess = () => { if (!used.result) tx.objectStore('objects').delete(oid) }
      }
    }
    const future = forward.filter(key => key !== id)
    if (local) tx.objectStore('heads').put({ id: current.id === id ? point.parent : current.id, forward: future }, project)
    await completed(tx)
    await refresh()
    forward = future
    if (current.id === id) {
      current = point.parent ? await loadCheckpoint(db, point.parent) : snapshot
      reconcile(snapshot)
    } else if (current.parent === id) current.parent = point.parent
  }

  return {
    local, points, create, switchTo, rename, remove, observe, reconcile, refresh,
    get list() { return [...points.values()].reverse() },
    get: id => loadCheckpoint(db, id),
    get current() { return current },
    get modified() { return changes.size > 0 },
    get next() {
      return forward.find(key => points.has(key)) ??
        (current.id && this.list.find(point => point.parent === current.id)?.id)
    },
  }
}
