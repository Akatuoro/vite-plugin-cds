import { createRepository, writeCheckpoint } from '../../node/runtime/checkpoints.js'
import { completed, insertSession, installationStore, pendingImages, readFiles, sessionFiles, sessionState, writeFiles } from './storage.js'
import { loadCheckpoint } from './checkpoints.js'
import { maxCheckpoints, sessionBundle } from './session-bundle.js'

const projectStores = ['sessions', 'files', 'points', 'heads']
const allStores = [...projectStores, 'trees', 'objects', 'installations']
const newId = () => 'session-' + crypto.randomUUID()

// Keep deletion from racing an editor in another tab. Multiple views can
// still work on the same session and regular saves remain incremental.
export function guardSession(current, events = window) {
  const key = id => 'playground-session:' + id
  let release, lease
  function acquire() {
    if (!current || !navigator.locks) return
    const closed = Promise.withResolvers()
    release = closed.resolve
    lease = navigator.locks.request(key(current.id), { mode: 'shared' }, () => closed.promise)
  }
  acquire()
  events.addEventListener('pagehide', () => release?.())
  events.addEventListener('pageshow', event => { if (event.persisted) acquire() })
  return async (id, task) => {
    if (!navigator.locks) return task()
    const active = id === current?.id
    if (active) { release(); await lease }
    try {
      return await navigator.locks.request(key(id), { ifAvailable: true }, async lock => {
        if (!lock) throw Error('Close other tabs using this session before deleting it.')
        return task()
      })
    } catch (reason) {
      if (active) acquire()
      throw reason
    }
  }
}

// Read one consistent working copy, cursor and branch graph. Callers that
// duplicate a session can write the copy in the very same transaction.
function readProject(tx, id, callback) {
  const session = tx.objectStore('sessions').get(id)
  const head = tx.objectStore('heads').get(id)
  const files = readFiles(tx.objectStore('files'), id)
  const points = tx.objectStore('points').index('project').getAll(id)
  points.onsuccess = () => {
    if (!session.result) return tx.abort()
    callback(session.result, files(), points.result, head.result)
  }
  return completed(tx).catch(error => { throw error ?? Error('Session or checkpoint no longer available.') })
}

export async function duplicateSession(db, id, name) {
  const project = newId()
  const tx = db.transaction([...projectStores, 'trees', 'home'], 'readwrite')
  const home = tx.objectStore('home')
  const entries = readFiles(home, id)
  await readProject(tx, id, (session, files, points, head) => {
    insertSession(tx, project, files, { name, label: session.label, state: session.state })
    writeFiles(home, project, entries())
    // Only metadata is mutable. Share the immutable Git objects and npm
    // images, even for large histories with many identical snapshots.
    const ids = new Map(points.map(point => [point.id, crypto.randomUUID()]))
    const trees = tx.objectStore('trees')
    for (const point of points) {
      const tree = trees.get(point.id)
      tree.onsuccess = () => {
        if (!tree.result) return tx.abort()
        writeCheckpoint(tx, {
          point: { ...point, project, id: ids.get(point.id), parent: ids.get(point.parent), commit: point.commit ?? point.id },
          tree: tree.result,
        })
      }
    }
    if (head) tx.objectStore('heads').put({
      id: ids.get(head.id), forward: head.forward.map(key => ids.get(key)).filter(Boolean),
    }, project)
  })
  return project
}

export async function exportSession(db, id, includeInstallations) {
  let data, ordered, positions
  await readProject(db.transaction(projectStores), id, (session, files, points, head) => {
    const byId = new Map(points.map(point => [point.id, point]))
    ordered = []
    positions = new Map()
    function add(point) {
      if (!point || positions.has(point.id)) return
      positions.set(point.id, null)
      add(byId.get(point.parent))
      positions.set(point.id, ordered.length)
      ordered.push(point)
    }
    for (const point of points.sort((a, b) => a.time - b.time)) add(point)
    data = {
      name: session.name, label: session.label, working: { ...session.state, files }, points: [],
      current: positions.get(head?.id) ?? null,
      forward: (head?.forward ?? []).filter(key => positions.has(key)).map(key => positions.get(key)),
    }
  })
  if (ordered.length > maxCheckpoints) throw Error('A bundle can contain up to ' + maxCheckpoints + ' checkpoints.')
  for (const point of ordered) {
    const { files } = await loadCheckpoint(db, point.id)
    data.points.push({ ...point, parent: positions.get(point.parent) ?? null, files })
  }
  const loadImage = async id => (await installationStore(db, { id })).bytes
  return sessionBundle(data, includeInstallations ? loadImage : undefined)
}

export async function importSession(db, data) {
  const project = newId()
  const { name, label, working, images, current, forward } = data
  const checkpoints = [], objects = new Map()
  const repo = createRepository()
  try {
    for (const { files, time, parent, ...point } of data.points) {
      const prepared = await repo.prepare(files, { ...point, parent: checkpoints[parent]?.point.id, project })
      prepared.point.time = time
      // Repeated snapshots often share large files. Retain and write just
      // one copy of each Git object across the entire imported graph.
      for (const [oid, bytes] of prepared.objects) objects.set(oid, bytes)
      checkpoints.push({ point: prepared.point, tree: prepared.tree })
    }
  } finally { repo.dispose() }
  // Nothing has been published until all validation and Git work succeeds.
  const tx = db.transaction(allStores, 'readwrite')
  const done = completed(tx)
  try {
    insertSession(tx, project, working.files, { name, label, state: sessionState(working) })
    for (const checkpoint of checkpoints) writeCheckpoint(tx, checkpoint)
    for (const [oid, bytes] of objects) tx.objectStore('objects').put(bytes, oid)
    if (current !== null || forward.length) tx.objectStore('heads').add({
      id: checkpoints[current]?.point.id, forward: forward.map(index => checkpoints[index].point.id),
    }, project)
    for (const [id, bytes] of images) tx.objectStore('installations').put({ bytes, saved: Date.now() }, id)
  } catch (error) {
    tx.abort()
    await done.catch(() => {})
    throw error
  }
  await done
  return project
}

const encoder = new TextEncoder()
const sizeOf = value => typeof value === 'string' ? encoder.encode(value).byteLength : value?.byteLength ?? 0

// Count each referenced object once per session. Use the same ownership
// calculation for deletion, inside a write transaction so a concurrent copy
// cannot lose its packages or history. Read payloads only to measure sizes.
async function inspect(db, id, starterFiles) {
  const deleting = Boolean(starterFiles)
  const tx = db.transaction([...allStores, 'reportSetups', 'home'], deleting ? 'readwrite' : 'readonly')
  const sessions = tx.objectStore('sessions')
  const files = tx.objectStore('files')
  const home = tx.objectStore('home')
  const points = tx.objectStore('points')
  const trees = tx.objectStore('trees')
  const usage = { files: 0, home: 0, history: 0, packages: 0, shared: 0, checkpoints: 0, missing: 0 }
  let next
  const projects = sessions.getAll()
  const reports = tx.objectStore('reportSetups').getAll()
  const metadata = points.getAll()
  const treeIds = trees.getAllKeys()
  const indexes = trees.getAll()
  if (!deleting) {
    const values = files.getAll(sessionFiles(id))
    values.onsuccess = () => {
      for (const value of values.result) usage.files += sizeOf(value)
    }
    const entries = home.getAll(sessionFiles(id))
    entries.onsuccess = () => {
      for (const entry of entries.result) usage.home += sizeOf(entry.data ?? entry.link)
    }
  }

  function account(store, key, field, shared) {
    if (deleting) {
      if (!shared) store.delete(key)
      return
    }
    const request = store.get(key)
    request.onsuccess = () => {
      const value = request.result
      if (!value) return usage.missing++
      const bytes = sizeOf(field === 'packages' ? value.bytes : value)
      usage[field] += bytes
      if (shared) usage.shared += bytes
    }
  }

  indexes.onsuccess = () => {
    if (!projects.result.some(session => session.id === id)) return tx.abort()
    const own = new Set(), objects = new Set(), otherObjects = new Set()
    const images = new Set(), otherImages = new Set()
    function collect(owner, state) {
      for (const image of state?.installations ?? []) (owner === id ? images : otherImages).add(image.id)
    }
    for (const report of reports.result) collect(undefined, report)
    for (const session of projects.result) {
      collect(session.id, session.state)
      if (session.id !== id) for (const image of pendingImages(session)) otherImages.add(image.id)
    }
    for (const point of metadata.result) {
      collect(point.project, point)
      if (point.project === id) own.add(point.id)
    }
    usage.checkpoints = own.size
    for (const [i, tree] of indexes.result.entries()) {
      const target = own.has(treeIds.result[i]) ? objects : otherObjects
      for (const key of tree.objects) target.add(key)
    }
    for (const key of objects) account(tx.objectStore('objects'), key, 'history', otherObjects.has(key))
    for (const key of images) account(tx.objectStore('installations'), key, 'packages', otherImages.has(key))
    if (!deleting) return
    for (const key of own) {
      points.delete(key)
      trees.delete(key)
    }
    tx.objectStore('heads').delete(id)
    files.delete(sessionFiles(id))
    home.delete(sessionFiles(id))
    sessions.delete(id)
    next = projects.result.filter(session => session.id !== id).sort((a, b) => (b.time ?? 0) - (a.time ?? 0))[0]?.id
    if (!next) {
      next = newId()
      insertSession(tx, next, starterFiles)
    }
  }
  await completed(tx).catch(error => { throw error ?? Error('Session no longer available.') })
  return deleting ? next : usage
}

export const sessionUsage = (db, id) => inspect(db, id)
export const deleteSession = (db, id, starterFiles) => inspect(db, id, starterFiles)
