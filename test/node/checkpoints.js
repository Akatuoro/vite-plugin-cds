import { completed, sessionFiles, sessionState, updateSession } from './storage.js'
import { legacyCheckpoints } from './snapshots.js'
import { createRepository } from '../../node/runtime/checkpoints.js'
import { savedDirectory } from '../../node/runtime/project-paths.js'

const stores = new WeakMap()
function repository(db) {
  if (!stores.has(db)) stores.set(db, createRepository(db))
  return stores.get(db)
}

function equal(a, b) {
  return a === b || (a instanceof Uint8Array && b instanceof Uint8Array &&
    a.length === b.length && a.every((byte, i) => byte === b[i]))
}

export function differences(a, b) {
  return [...new Set([...a.keys(), ...b.keys()])].filter(path => !equal(a.get(path), b.get(path)))
}

// Only project dependencies can make a checkpoint dirty. A global install
// belongs to the session, including when loading a pre-existing checkpoint.
function localInstallations(images = []) {
  return images.filter(image => image.dir !== null)
}

function checkoutInstallations(point, working) {
  const global = working?.installations?.find(image => image.dir === null)
  // An older bundle may have saved its only copy of a tool on a checkpoint.
  return global ? [global, ...localInstallations(point.installations)] : point.installations
}

function sameInstallations(left, right) {
  const a = localInstallations(left), b = localInstallations(right)
  return a.length === b.length && a.every(({ dir, id }) =>
    b.some(image => dir === image.dir && id === image.id))
}

export function title(point) {
  return point.name || (point.draft ? 'Draft · ' : '') + point.label
}

// Persist the cursor and files together. Never replace unseen changes from a
// second tab that still has the same local workspace open.
async function switchWorkspace(db, project, snapshot, next, forward) {
  const tx = db.transaction(['heads', 'files', 'sessions'], 'readwrite')
  const store = tx.objectStore('files')
  const keys = store.getAllKeys(sessionFiles(project))
  const values = store.getAll(sessionFiles(project))
  let stale = false
  values.onsuccess = () => {
    stale = keys.result.length !== snapshot.files.size ||
      keys.result.some(([, key], i) => !equal(values.result[i], snapshot.files.get(key)))
    if (stale) return
    tx.objectStore('heads').put({ id: next.id, forward }, project)
    updateSession(tx, project, { state: { ...sessionState(next), installations: checkoutInstallations(next, snapshot) } })
    for (const name of differences(snapshot.files, next.files)) {
      if (next.files.has(name)) store.put(next.files.get(name), [project, name])
      else store.delete([project, name])
    }
  }
  await completed(tx)
  if (stale) throw Error('Saved files changed in another tab. Reload before switching checkpoints.')
}

export async function projectKey(params, hash) {
  if (params.has('npm')) return 'npm:' + params.get('npm')
  if (params.has('github') || params.has('gist')) {
    return JSON.stringify(['github', 'gist', 'ref', 'path'].map(key => params.get(key)))
  }
  if (params.has('checkpoint') && !params.has('embed')) return 'copy:' + params.get('checkpoint')
  // Don't duplicate a shared project's source in every history record.
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hash))
  return 'link:' + btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

export async function loadCheckpoint(db, id) {
  const point = await (id.startsWith('[') ? legacyCheckpoints('get', id) : repository(db).load(id))
  if (point) {
    point.cwd = savedDirectory(point.cwd)
    if (point.launch) point.launch.cwd = savedDirectory(point.launch.cwd)
  }
  return point
}

// "Open copy" starts a fresh runtime, so it needs the originating session's
// current CLI image even when the checkpoint predates the install.
export async function checkpointCopy(db, id) {
  const point = await loadCheckpoint(db, id)
  if (!point?.project) return point
  const owner = db.transaction('sessions').objectStore('sessions').get(point.project)
  await completed(owner.transaction)
  point.installations = checkoutInstallations(point, owner.result?.state)
  return point
}

// One cursor per working copy. A link always starts from its original source,
// while the regular workspace resumes its last selection plus autosaved edits.
export async function openHistory(db, project, capture) {
  // The offline build includes the bundled Git worker. An already open
  // development tab still uses a Vite-only worker URL, so load it now.
  if (import.meta.env.DEV) await repository(db).warm()
  const local = project === 'local' || project.startsWith('session-')
  const points = new Map()
  const changes = new Set()
  const initial = capture()
  let current = initial
  let installations = initial.installations
  let forward = []
  async function refresh() {
    const list = await repository(db).list(project)
    points.clear()
    for (const point of list.sort((a, b) => a.time - b.time)) points.set(point.id, point)
    forward = forward.filter(id => points.has(id))
    if (!current.id) return
    // Another tab can remove the selected checkpoint or change its parent.
    const saved = points.get(current.id)
    if (saved) Object.assign(current, { name: saved.name, parent: saved.parent })
    else {
      const snapshot = capture()
      current = points.has(current.parent) ? await loadCheckpoint(db, current.parent) : snapshot
      reconcile(snapshot)
    }
  }
  await refresh()
  const cursor = await repository(db).head(project)
  if (points.has(cursor?.id)) {
    const saved = await loadCheckpoint(db, cursor.id)
    const changed = differences(saved.files, initial.files)
    if (local || !changed.length && saved.command === initial.command) {
      current = saved
      forward = cursor.forward
      for (const path of changed) changes.add(path)
    }
  }

  function observe(entries, images) {
    installations = images
    for (const [path, content] of entries) {
      if (equal(content, current.files.get(path))) changes.delete(path)
      else changes.add(path)
    }
  }

  function reconcile(snapshot) {
    installations = snapshot.installations
    changes.clear()
    for (const path of differences(current.files, snapshot.files)) changes.add(path)
  }

  function autoLabel(snapshot, [first, ...others], draft) {
    let label = 'Initial project'
    if (current.id) {
      if (!first && !sameInstallations(current.installations, snapshot.installations)) label = 'Dependencies'
      else if (!first) label = current.command === snapshot.command ? 'Checkpoint' : 'Run command'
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

  function environmentChanged(snapshot) {
    return current.custom !== snapshot.custom || !sameInstallations(current.installations, snapshot.installations)
  }

  async function create(snapshot, draft = false) {
    if (current.id && !draft) await refresh()
    const changed = differences(current.files, snapshot.files)
    // Materialize the opening state only once the user starts using history.
    if (!current.id && (changed.length || environmentChanged(snapshot))) await create(current)
    const label = autoLabel(snapshot, changed, draft)
    const parent = current.id
    const { files, command } = snapshot
    const point = await repository(db).save(files, {
      project, parent, name: '', label, command, draft, ...sessionState(snapshot),
      installations: localInstallations(snapshot.installations),
    }, local || !parent)
    const { id } = point
    current = { ...point, files }
    installations = snapshot.installations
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
    if (differences(current.files, snapshot.files).length || environmentChanged(snapshot)) {
      await create(snapshot, true)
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
    if (local) await switchWorkspace(db, project, snapshot, next, future)
    forward = future
    current = next
    installations = next.installations
    changes.clear()
    return next
  }

  async function rename(id, name) {
    const tx = db.transaction('points', 'readwrite')
    const row = tx.objectStore('points').openCursor(id)
    row.onsuccess = () => {
      if (row.result) row.result.update({ ...row.result.value, name: name.trim() })
    }
    await completed(tx)
    await refresh()
    if (!points.has(id)) throw Error('This checkpoint is no longer available.')
  }

  async function remove(id) {
    if (id.startsWith('[')) return legacyCheckpoints('delete', id)
    const tx = db.transaction(['points', 'objects', 'trees', 'heads'], 'readwrite')
    const metadata = tx.objectStore('points')
    const trees = tx.objectStore('trees')
    // Reparent only the children that still exist in this transaction.
    const head = tx.objectStore('heads').openCursor(project)
    const list = metadata.index('project').getAll(project)
    list.onsuccess = () => {
      const point = list.result.find(item => item.id === id)
      if (!point) return
      metadata.delete(id)
      for (const child of list.result) {
        if (child.parent === id) metadata.put({ ...child, parent: point.parent })
      }
      if (head.result) {
        const cursor = head.result.value
        if (cursor.id === id) cursor.id = point.parent
        cursor.forward = cursor.forward.filter(key => key !== id)
        head.result.update(cursor)
      }
    }
    const tree = trees.get(id)
    trees.delete(id)
    tree.onsuccess = () => {
      for (const oid of tree.result?.objects ?? []) {
        const used = trees.index('objects').count(oid)
        used.onsuccess = () => { if (!used.result) tx.objectStore('objects').delete(oid) }
      }
    }
    await completed(tx)
  }

  return {
    project, points, create, switchTo, rename, remove, observe, reconcile, refresh,
    get forward() { return forward },
    get list() { return [...points.values()].reverse() },
    get: id => loadCheckpoint(db, id),
    get current() { return current },
    get modified() { return changes.size > 0 || !sameInstallations(current.installations, installations) },
    get next() {
      return forward.find(key => points.has(key)) ??
        (current.id && this.list.find(point => point.parent === current.id)?.id)
    },
  }
}
