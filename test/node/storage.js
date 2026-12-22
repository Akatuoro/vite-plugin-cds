export function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error)
  })
}

export function openDatabase(initial) {
  const request = indexedDB.open('node-playground', 2)
  request.onupgradeneeded = () => {
    const db = request.result
    if (!db.objectStoreNames.contains('files')) {
      const store = db.createObjectStore('files')
      for (const [name, content] of initial) store.put(content, name)
    }
    db.createObjectStore('heads')
    db.createObjectStore('points', { keyPath: 'id' }).createIndex('project', 'project')
    db.createObjectStore('trees').createIndex('objects', 'objects', { multiEntry: true })
    db.createObjectStore('objects')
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

// Store changed files individually so another tab's unrelated edits survive.
export async function openProject(db, initial, status) {
  const store = db.transaction('files').objectStore('files')
  const keys = store.getAllKeys()
  const values = store.getAll()
  await completed(store.transaction)
  const files = new Map(keys.result.map((key, index) => [key, values.result[index]]))
  let revision = 0, resetting = false
  const unsaved = new Map()
  status.hidden = true
  status.textContent = 'Saved in this browser'

  function save(changes) {
    if (!changes.length) return
    for (const [name, content] of changes) unsaved.set(name, content)
    if (resetting) return
    const id = ++revision
    status.hidden = false
    status.textContent = 'Saving…'
    try {
      const transaction = db.transaction('files', 'readwrite')
      const store = transaction.objectStore('files')
      for (const [name, content] of unsaved) {
        if (content === undefined) store.delete(name)
        else store.put(content, name)
      }
      transaction.oncomplete = () => {
        if (revision !== id) return
        unsaved.clear()
        status.hidden = true
        status.textContent = 'Saved in this browser'
      }
      transaction.onabort = () => { if (revision === id) failed() }
    } catch { failed() }
  }

  function failed() {
    revision++
    status.textContent = 'Save failed · Keep this tab open'
  }

  async function reset() {
    // Queue behind earlier saves and block late writes from running processes until reload.
    resetting = true
    try {
      const transaction = db.transaction(['files', 'heads'], 'readwrite')
      const store = transaction.objectStore('files')
      transaction.objectStore('heads').delete('local')
      store.clear()
      for (const [name, content] of initial) store.put(content, name)
      await completed(transaction)
    } catch (error) {
      resetting = false
      save([...unsaved])
      throw error
    }
  }

  return { files, save, reset }
}
