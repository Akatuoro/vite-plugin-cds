import { prepareMounts } from './mounts.js'
import { createPortRegistry } from './ports.js'
import { previewBridge } from './preview.js'
import { createCommandQueue } from './command-queue.js'
import { createJobs } from './jobs.js'

export function createRuntime({
  print = console.log, preview, env, onFiles, fetchOrigins = [], mounts = {}, commandTimeout = 15000,
} = {}) {
  if (!Number.isInteger(commandTimeout) || commandTimeout < 1 || commandTimeout > 0x7fffffff) {
    throw RangeError('Expected a positive command timeout in milliseconds')
  }
  const directories = prepareMounts(mounts)
  const registry = createPortRegistry(() => bridge?.sync(), fetchOrigins)
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  if (directories.length) worker.postMessage({ mounts: directories })
  const bridge = preview ? previewBridge(registry, preview) : undefined
  const jobs = createJobs({ worker, registry, bridge, print, commandTimeout })
  const { enqueue, interrupt, dispose } = createCommandQueue(worker, {
    execute: jobs.execute,
    onFiles,
    onDispose() {
      bridge?.dispose()
      jobs.dispose()
    },
  })

  function run(command, sources = {}, change) {
    return enqueue({ command, sources, env, change })
  }
  // An editor save needs no copy of the entire project and dependency tree.
  run.sync = sources => enqueue({ sync: true, sources })
  run.stopAll = jobs.stopAll
  run.replace = sources => enqueue({ replace: true, sources, command: '' })
  run.dispose = dispose
  run.watching = jobs.watching
  run.interrupt = interrupt
  return run
}
