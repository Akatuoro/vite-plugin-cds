// Store changed files individually so another tab's unrelated edits survive.
export async function openProject(initial, status) {
  const request = indexedDB.open('node-playground', 1)
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('files')
    for (const [name, content] of initial) store.put(content, name)
  }
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const store = db.transaction('files').objectStore('files')
  const keys = store.getAllKeys()
  const values = store.getAll()
  await new Promise((resolve, reject) => {
    store.transaction.oncomplete = resolve
    store.transaction.onabort = () => reject(store.transaction.error)
  })
  const files = new Map(keys.result.map((key, index) => [key, values.result[index]]))
  let revision = 0
  const unsaved = new Map()
  status.hidden = true
  status.textContent = 'Saved in this browser'

  function save(changes) {
    if (!changes.length) return
    for (const [name, content] of changes) unsaved.set(name, content)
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

  return { files, save }
}
