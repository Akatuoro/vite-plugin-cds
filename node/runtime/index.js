import { prepareMounts } from './mounts.js'
import { createPortRegistry } from './ports.js'
import { previewBridge } from './preview.js'
import { createCommandQueue } from './command-queue.js'
import { createJobs, sqliteModule } from './jobs.js'
import { openDatabaseFile } from './databases.js'
import { httpClient } from './http-client.js'

export function createRuntime({
  print = console.log, preview, env, onFiles, fetchOrigins = [], mounts = {}, commandTimeout = 15000,
  inspectDatabases = false, onNetwork, installationStore, onHome,
} = {}) {
  if (!Number.isInteger(commandTimeout) || commandTimeout < 1 || commandTimeout > 0x7fffffff) {
    throw RangeError('Expected a positive command timeout in milliseconds')
  }
  const directories = prepareMounts(mounts)
  const registry = createPortRegistry(() => bridge?.sync(), fetchOrigins, onNetwork)
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  if (directories.length) worker.postMessage({ mounts: directories })
  const bridge = preview ? previewBridge(registry, preview) : undefined
  const jobs = createJobs({ worker, registry, bridge, print, commandTimeout, inspectDatabases, offlineVite: preview?.offlineVite })
  const databases = new Set()
  let disposed = false
  const { enqueue, interrupt, dispose } = createCommandQueue(worker, {
    execute: (payload, signal) => payload.installation
      ? installationStore(payload.installation)
      : jobs.execute(payload, signal),
    onFiles, onHome,
    onDispose() {
      disposed = true
      for (const db of databases) db.close()
      bridge?.dispose()
      jobs.dispose()
    },
  })

  function run(command, sources = {}, change) {
    return enqueue({ command, sources, env, change, persist: !!installationStore })
  }
  // An editor save needs no copy of the entire project and dependency tree.
  run.sync = sources => enqueue({ sync: true, sources })
  // Only the owning application supplies and receives private home files.
  run.openHome = home => enqueue({ sync: true, home })
  run.fetch = httpClient(registry)
  run.ports = () => registry.bindings().filter(binding => !binding.tcp).map(binding => binding.port)
  run.databases = jobs.databases
  run.openDatabase = async bytes => {
    const sqlite = await sqliteModule()
    if (disposed) throw Error('Runtime disposed')
    const db = openDatabaseFile(sqlite, bytes, client => databases.delete(client))
    databases.add(db)
    return db
  }
  run.server = (pid, port) => {
    const binding = registry.bindings().find(b => b.owner.pid === pid && b.port === port && !b.tcp)
    if (!binding) throw Error('No HTTP server on port ' + port)
    return { pid, port, url: 'http://localhost:' + port, fetch: httpClient(registry, binding), stop: () => jobs.stop(pid) }
  }
  run.stop = jobs.stop
  run.stopAll = jobs.stopAll
  run.replace = (sources, cwd, installations) => enqueue({
    replace: true, sources, cwd, command: '', persist: !!installationStore, installations,
  })
  run.dispose = dispose
  run.watching = jobs.watching
  run.interrupt = interrupt
  return run
}
