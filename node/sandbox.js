import { createRuntime } from './runtime/index.js'
import { createCheckpointStores, createRepository } from './runtime/checkpoints.js'
import { inProject, projectRoot, savedDirectory, validatePaths } from './runtime/project-paths.js'

function storage(key) {
  if (key === undefined) return
  if (typeof key !== 'string' || !key.trim()) throw TypeError('Expected a non-empty storage key')
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('node-sandbox:' + key, 1)
    request.onupgradeneeded = () => createCheckpointStores(request.result)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
  })
}

function sources(files) {
  const values = files instanceof Map ? Object.fromEntries(files) : files
  if (!values || ![Object.prototype, null].includes(Object.getPrototypeOf(values))) {
    throw TypeError('Expected a map of project files')
  }
  validatePaths(Object.keys(values))
  for (const [name, content] of Object.entries(values)) {
    if (name.endsWith('/') ? content !== null : typeof content !== 'string' && !(content instanceof Uint8Array)) {
      throw TypeError('Expected text, bytes or an empty directory for ' + name)
    }
  }
  return values
}

function checked(result) {
  if (result.failed) throw Error(result.text || 'Sandbox command failed')
  return result
}

const metadata = ({ id, parent, name, cwd, time }) => ({ id, parent, name, cwd: savedDirectory(cwd), time })

/** A browser sandbox with a private file tree, processes, ports and Git history. */
export async function createSandbox({ files = {}, cwd = projectRoot, storageKey, ...options } = {}) {
  const db = await storage(storageKey)
  const history = createRepository(db)
  const project = 'sandbox'
  let run, head, disposed = false, queue = Promise.resolve()

  // Serialize multi-step operations too. A restore must not race an exec
  // between reading the tree and replacing the working directory.
  function enqueue(action) {
    const result = queue.then(() => {
      if (disposed) throw Error('Sandbox disposed')
      return action()
    })
    queue = result.catch(() => {})
    return result
  }

  async function snapshot() {
    const { files, cwd } = checked(await run(''))
    const entries = Object.entries(files).filter(([name]) => !name.split('/').includes('node_modules'))
    return { files: new Map(entries), cwd: inProject(cwd) ? cwd : projectRoot }
  }

  async function replace(point) {
    run.stopAll()
    checked(await run.replace(sources(point.files), savedDirectory(point.cwd)))
  }

  async function start(command, { port } = {}) {
    const result = checked(await run(command))
    const { pid, ports, previewURL, text } = result
    const target = port ?? ports?.[0]
    if (!ports?.includes(target)) {
      if (pid) await run.stop(pid)
      throw Error('Command did not start the requested HTTP server. ' + text)
    }
    return { ...run.server(pid, target), ports, previewURL, text }
  }

  async function checkpoint(name = '') {
    if (typeof name !== 'string') throw TypeError('Expected a checkpoint name')
    const { files, cwd } = await snapshot()
    const point = await history.save(files, { project, name, cwd, label: name || 'Checkpoint', parent: head })
    head = point.id
    return point.id
  }

  async function restore(id) {
    const point = await history.load(id)
    await replace(point)
    await history.select(project, id)
    head = id
    return metadata(point)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    run?.dispose()
    history.dispose()
    db?.close()
  }

  try {
    run = createRuntime({ commandTimeout: 120000, ...options })
    head = (await history.head(project))?.id
    if (head) await replace(await history.load(head))
    else await replace({ files, cwd })
  } catch (error) {
    dispose()
    throw error
  }

  return {
    mount: files => enqueue(async () => { checked(await run.sync(sources(files))) }),
    writeFile: (name, data) => enqueue(async () => { checked(await run.sync(sources({ [name]: data }))) }),
    readFile: name => enqueue(async () => {
      validatePaths([name])
      const { files } = await snapshot()
      if (!files.has(name)) throw Error('File not found: ' + name)
      return files.get(name)
    }),
    remove: name => enqueue(async () => {
      validatePaths([name])
      const directory = name.endsWith('/')
      checked(await run('', {}, { from: directory ? name.slice(0, -1) : name, directory }))
    }),
    files: () => enqueue(async () => Object.fromEntries((await snapshot()).files)),
    exec: command => enqueue(async () => {
      const { text, failed, cwd, pid, ports, previewURL, exitCode } = await run(command)
      return { text, failed, cwd, pid, ports, previewURL, exitCode: exitCode ?? (failed ? 1 : 0) }
    }),
    start: (command, options) => enqueue(() => start(command, options)),
    fetch: run.fetch,
    ports: run.ports,
    databases: run.databases,
    checkpoint: name => enqueue(() => checkpoint(name)),
    checkpoints: () => enqueue(async () => (await history.list(project)).map(metadata).sort((a, b) => a.time - b.time)),
    restore: id => enqueue(() => restore(id)),
    fork: id => enqueue(async () => {
      const { files, cwd } = await (id === undefined ? snapshot() : history.load(id))
      return createSandbox({ ...options, preview: undefined, files, cwd })
    }),
    get head() { return head },
    interrupt: run.interrupt,
    stop: pid => enqueue(() => pid === undefined ? run.stopAll() : run.stop(pid)),
    dispose,
    [Symbol.asyncDispose]: async () => dispose(),
  }
}
