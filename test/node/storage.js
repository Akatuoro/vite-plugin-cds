import { completed, createCheckpointStores } from '../../node/runtime/checkpoints.js'
export { completed }

export const sessionFiles = id => IDBKeyRange.bound([id], [id, []])
const first = { id: 'local', number: 1 }

export function openDatabase(initial) {
  const request = indexedDB.open('node-playground', 5)
  request.onupgradeneeded = ({ oldVersion }) => {
    const db = request.result
    // Home files can contain credentials. Keep them out of project files,
    // session metadata, Git objects, shared links and portable bundles.
    db.createObjectStore('home')
    if (oldVersion >= 4) return
    db.createObjectStore('reportSetups')
    if (oldVersion >= 3) return
    if (!db.objectStoreNames.contains('files')) {
      const store = db.createObjectStore('files')
      for (const [name, content] of initial) store.put(content, [first.id, name])
    } else {
      // v1 and v2 used bare file names. Keep the original cursor and Git
      // history under "local" and move only the original string keys.
      const store = request.transaction.objectStore('files')
      const requestFiles = store.openCursor(IDBKeyRange.upperBound([], true))
      requestFiles.onsuccess = () => {
        const cursor = requestFiles.result
        if (!cursor) return
        store.put(cursor.value, [first.id, cursor.key])
        cursor.delete()
        cursor.continue()
      }
    }
    if (!db.objectStoreNames.contains('heads')) createCheckpointStores(db)
    db.createObjectStore('sessions', { keyPath: 'id' }).put(first)
    db.createObjectStore('installations').createIndex('saved', 'saved')
  }
  return new Promise((resolve, reject) => {
    let blocked = false
    request.onsuccess = () => {
      if (blocked) return request.result.close()
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onblocked = () => {
      blocked = true
      reject(new DOMException('Close older playground tabs and reload to upgrade storage.', 'VersionError'))
    }
    request.onerror = () => reject(request.error)
  })
}

async function read(request) {
  await completed(request.transaction)
  return request.result
}

const gracePeriod = 86400000

export function pendingImages(session) {
  const recent = Date.now() - gracePeriod
  return (session.pending ?? []).filter(image => image.saved > recent)
}

export async function installationStore(db, { id, bytes }, owner) {
  if (!bytes) return await read(db.transaction('installations').objectStore('installations').get(id)) ?? {}
  const tx = db.transaction(owner ? ['installations', 'sessions'] : 'installations', 'readwrite')
  const saved = Date.now()
  tx.objectStore('installations').put({ bytes, saved }, id)
  // npm can publish several archives before the terminal saves the working
  // copy. Deleting a different project must not reclaim them in that gap.
  if (owner) {
    const sessions = tx.objectStore('sessions')
    const request = sessions.get(owner)
    request.onsuccess = () => {
      if (!request.result) return tx.abort()
      const pending = pendingImages(request.result).filter(image => image.id !== id)
      pending.push({ id, saved })
      sessions.put({ ...request.result, pending })
    }
  }
  await completed(tx)
  return {}
}

// Scope the cache to the exact shared link. Its key is a digest, and its
// installation references are local. Never accept image IDs from a link.
export async function readReportSetup(db, key) {
  const tx = db.transaction('reportSetups', 'readwrite')
  const store = tx.objectStore('reportSetups')
  const found = store.get(key)
  found.onsuccess = () => {
    if (found.result) store.put({ ...found.result, used: Date.now() }, key)
  }
  return read(found)
}

export async function saveReportSetup(db, key, setup) {
  const tx = db.transaction('reportSetups', 'readwrite')
  tx.objectStore('reportSetups').put({ ...setup, used: Date.now() }, key)
  await completed(tx)
}

// A different tab can be between saving an install and publishing its
// reference. Only reclaim older images, and never read their payloads here.
export async function collectInstallations(db) {
  const tx = db.transaction(['installations', 'sessions', 'points', 'reportSetups'], 'readwrite')
  const store = tx.objectStore('installations')
  const sessions = tx.objectStore('sessions').getAll()
  const points = tx.objectStore('points').getAll()
  const referenced = new Set()
  const cursor = tx.objectStore('reportSetups').openCursor()
  cursor.onsuccess = () => {
    const row = cursor.result
    if (row) {
      if (row.value.used < Date.now() - 30 * gracePeriod) row.delete()
      else for (const image of row.value.installations) referenced.add(image.id)
      return row.continue()
    }
    const keys = store.index('saved').getAllKeys(IDBKeyRange.upperBound(Date.now() - gracePeriod))
    keys.onsuccess = () => {
      for (const session of sessions.result) for (const image of session.state?.installations ?? []) referenced.add(image.id)
      for (const point of points.result) for (const image of point.installations ?? []) referenced.add(image.id)
      for (const id of keys.result) if (!referenced.has(id)) store.delete(id)
    }
  }
  await completed(tx)
}

export function listSessions(db) {
  return read(db.transaction('sessions').objectStore('sessions').getAll())
}

export function sessionState({ active, cwd, custom, selection, report, launch, installations, prepared }) {
  return { active, cwd, custom, selection, report, launch, installations, prepared }
}

export function updateSession(tx, id, fields) {
  const store = tx.objectStore('sessions')
  const request = store.get(id)
  request.onsuccess = () => {
    if (!request.result) return tx.abort()
    const updated = { ...request.result, ...fields, time: Date.now() }
    if (updated.pending) {
      updated.pending = pendingImages(updated).filter(({ id }) =>
        updated.state && !updated.state.installations?.some(image => image.id === id))
      if (!updated.pending.length) delete updated.pending
    }
    store.put(updated)
  }
}

export async function renameSession(db, id, name) {
  const tx = db.transaction('sessions', 'readwrite')
  updateSession(tx, id, { name: name.trim() })
  await completed(tx)
}

// Two tabs can launch the same session. Once a Vite host is assigned it
// stays with that session and never travels in a bundle or duplicate.
export async function claimPreviewToken(db, id, token) {
  const tx = db.transaction('sessions', 'readwrite')
  const store = tx.objectStore('sessions')
  const request = store.get(id)
  request.onsuccess = () => {
    if (!request.result) return tx.abort()
    if (!request.result.viteToken && token) {
      request.result.viteToken = token
      store.put(request.result)
    }
  }
  await completed(tx)
  return request.result.viteToken
}

export function insertSession(tx, id, files, fields = {}) {
  const sessions = tx.objectStore('sessions')
  const all = sessions.getAll()
  all.onsuccess = () => {
    const number = Math.max(0, ...all.result.map(item => item.number)) + 1
    sessions.add({ id, number, ...fields, time: Date.now() })
  }
  writeFiles(tx.objectStore('files'), id, files)
}

export function readFiles(store, id) {
  const keys = store.getAllKeys(sessionFiles(id))
  const values = store.getAll(sessionFiles(id))
  return () => new Map(keys.result.map(([, key], index) => [key, values.result[index]]))
}

export function writeFiles(store, id, changes) {
  for (const [name, content] of changes) {
    if (content === undefined) store.delete([id, name])
    else store.put(content, [id, name])
  }
}

export async function newSession(db, snapshot, label, history, home) {
  const id = 'session-' + crypto.randomUUID()
  const tx = db.transaction(['sessions', 'files', 'home', 'points', 'heads'], 'readwrite')
  insertSession(tx, id, snapshot.files, { label, state: sessionState(snapshot) })
  if (home) writeFiles(tx.objectStore('home'), id, home)
  // A kept link turns its private checkpoint history into local history.
  // Reopening the link still starts with the original, unmodified sources.
  if (history) {
    for (const point of history.points.values()) tx.objectStore('points').put({ ...point, project: id })
    tx.objectStore('heads').delete(history.project)
    if (history.current.id) tx.objectStore('heads').put({ id: history.current.id, forward: history.forward }, id)
  }
  await completed(tx)
  return id
}

// Store changed files individually so another tab's unrelated edits survive.
export async function openProject(db, id, initial, status) {
  const tx = db.transaction(['sessions', 'files', 'home'])
  const session = tx.objectStore('sessions').get(id)
  const files = readFiles(tx.objectStore('files'), id)
  const home = readFiles(tx.objectStore('home'), id)
  await completed(tx)
  if (!session.result) throw Error('Session no longer available')
  let revision = 0, resetting = false
  const unsaved = new Map(), unsavedHome = new Map()
  status.hidden = true
  status.textContent = 'Saved in this browser'

  async function save(changes, fields, flush = false, homeChanges = []) {
    for (const [name, content] of changes) unsaved.set(name, content)
    for (const [name, entry] of homeChanges) unsavedHome.set(name, entry)
    if (resetting) return
    const version = ++revision
    status.hidden = false
    status.textContent = 'Saving…'
    try {
      const transaction = db.transaction(['files', 'home', 'sessions'], 'readwrite')
      writeFiles(transaction.objectStore('files'), id, unsaved)
      writeFiles(transaction.objectStore('home'), id, unsavedHome)
      updateSession(transaction, id, fields)
      await completed(transaction)
      if (revision !== version) return
      unsaved.clear()
      unsavedHome.clear()
      status.hidden = true
      status.textContent = 'Saved in this browser'
    } catch (error) {
      if (revision === version) status.textContent = 'Save failed · Keep this tab open'
      if (flush) throw error ?? Error('Could not save this session. Keep this tab open.')
    }
  }

  async function reset() {
    // Queue behind earlier saves and block late writes from running processes until reload.
    resetting = true
    try {
      const transaction = db.transaction(['files', 'home', 'heads', 'sessions'], 'readwrite')
      const store = transaction.objectStore('files')
      transaction.objectStore('home').delete(sessionFiles(id))
      transaction.objectStore('heads').delete(id)
      updateSession(transaction, id, { state: undefined, label: undefined, viteToken: undefined })
      store.delete(sessionFiles(id))
      for (const [name, content] of initial) store.put(content, [id, name])
      await completed(transaction)
    } catch (error) {
      resetting = false
      save([...unsaved])
      throw error
    }
  }

  return { files: files(), home: home(), session: session.result, save, reset }
}
