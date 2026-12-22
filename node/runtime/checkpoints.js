export function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error)
  })
}

export function createCheckpointStores(db) {
  db.createObjectStore('heads')
  db.createObjectStore('points', { keyPath: 'id' }).createIndex('project', 'project')
  db.createObjectStore('trees').createIndex('objects', 'objects', { multiEntry: true })
  db.createObjectStore('objects')
}

export function writeCheckpoint(tx, { point, tree, objects }) {
  tx.objectStore('points').add(point)
  tx.objectStore('trees').add(tree, point.id)
  if (objects) for (const [oid, bytes] of objects) tx.objectStore('objects').put(bytes, oid)
}

async function read(request) {
  await completed(request.transaction)
  return request.result
}

async function readTree(db, id) {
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
  return { point: point.result, objects, folders: tree.result?.folders }
}

// One lazy Git worker per repository. Only project files enter the worker.
// Without an IndexedDB connection the same Git objects live in memory.
export function createRepository(db) {
  let worker, disposed = false
  const pending = new Set()
  const memory = new Map(), blobs = new Map(), heads = new Map()

  function stop(reason) {
    worker?.terminate()
    worker = undefined
    for (const task of pending) task.reject(reason)
  }
  async function git(data) {
    if (disposed) throw Error('Checkpoint repository closed')
    if (!worker) {
      worker = new Worker(new URL('./checkpoint-worker.js', import.meta.url), { type: 'module' })
      worker.onerror = event => stop(Error(event.message || 'Could not load Git'))
    }
    const { port1, port2 } = new MessageChannel()
    const task = Promise.withResolvers()
    pending.add(task)
    port1.onmessage = ({ data }) => data.error ? task.reject(Error(data.error)) : task.resolve(data.result)
    try {
      worker.postMessage(data, [port2])
      return await task.promise
    } finally {
      pending.delete(task)
      port1.close()
    }
  }

  // Imported histories prepare their Git objects before opening a single
  // write transaction for the whole session.
  async function prepare(files, metadata, parent = metadata.parent) {
    const { id, objects, folders } = await git({ files, parent, label: metadata.label })
    const point = { ...metadata, id, time: Date.now() }
    const tree = { objects: [...objects.keys()], folders }
    return { point, tree, objects }
  }

  async function save(files, metadata, select = true) {
    const { project, parent } = metadata
    // A duplicated session has independent point IDs over shared commits.
    const base = db && parent ? await read(db.transaction('points').objectStore('points').get(parent)) : undefined
    const { point, tree, objects } = await prepare(files, metadata, base?.commit)
    const { id } = point
    const head = { id, forward: [] }
    if (db) {
      const tx = db.transaction(['points', 'trees', 'objects', 'heads'], 'readwrite')
      writeCheckpoint(tx, { point, tree, objects })
      if (select) tx.objectStore('heads').put(head, project)
      await completed(tx)
    } else {
      memory.set(id, { point, tree })
      for (const [oid, bytes] of objects) blobs.set(oid, bytes)
      if (select) heads.set(project, head)
    }
    return point
  }

  async function load(id) {
    const saved = memory.get(id)
    const { point, objects, folders } = db ? await readTree(db, id) : {
      point: saved?.point, folders: saved?.tree.folders,
      objects: new Map(saved?.tree.objects.map(oid => [oid, blobs.get(oid)])),
    }
    if (!point || !folders) throw Error('This checkpoint is no longer available.')
    const files = await git({ id: point.commit ?? id, objects, folders })
    return { ...point, files }
  }

  return {
    load, save, prepare,
    warm: () => git({ warm: true }),
    list: project => db ? read(db.transaction('points').objectStore('points').index('project').getAll(project))
      : [...memory.values()].map(({ point }) => point).filter(point => point.project === project),
    head: project => db ? read(db.transaction('heads').objectStore('heads').get(project)) : heads.get(project),
    async select(project, id) {
      const head = { id, forward: [] }
      if (!db) return heads.set(project, head)
      const tx = db.transaction('heads', 'readwrite')
      tx.objectStore('heads').put(head, project)
      await completed(tx)
    },
    dispose() {
      disposed = true
      stop(Error('Checkpoint repository closed'))
      memory.clear()
      blobs.clear()
      heads.clear()
    },
  }
}
