import { prepareMounts } from './mounts.js'
import { inline } from './launch.js'
import { viteHost } from './vite-browser/host.js'
import runtimeSource from 'virtual:node-runtime'
import sqliteURL from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url'
import { createPortRegistry } from './ports.js'
import { previewBridge } from './preview.js'
import { script } from './scripts.js'
import { createProcessTable, supervise } from './supervisor.js'

// The opaque worker cannot fetch assets. Keep the original bytes in this tab
// so a fresh in-memory database can also be started while offline.
let runtime, sqliteAssets
async function loadSqlite() {
  const [{ default: source }, response] = await Promise.all([
    import('virtual:sqlite-driver'), fetch(sqliteURL),
  ])
  if (!response.ok) throw Error('Could not load SQLite WASM: ' + response.status)
  return { source: script(source, inline), wasmBinary: await response.arrayBuffer() }
}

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
  let queue = Promise.resolve()
  let pending
  let failure
  worker.onerror = event => {
    failure = Error(event.message || 'Runtime worker stopped')
    pending?.reject(failure)
  }
  worker.onmessage = async ({ data }) => {
    if (data.changed) return onFiles?.(data.changed)
    if (!data.execute) {
      pending.resolve(pending.cancelled ? { files: data.files, cwd: data.cwd, bins: data.bins, text: '^C', failed: true } : data)
      pending = undefined
      return
    }
    try {
      data.reply.postMessage(await execute(data.execute))
    } catch (error) {
      data.reply.postMessage({ text: error.message, failed: true })
    } finally {
      data.reply.close()
    }
  }

  const bridge = preview && previewBridge(registry, preview)
  const processes = createProcessTable()

  async function control(command, args) {
    if (command === 'ps') return { text: processes.list(args) }
    if (command === 'kill' && (args.length === 1 || (args.length === 2 && ['-9', '-KILL'].includes(args[0])))) {
      const pid = Number(args.at(-1))
      await processes.stop(pid, args.length === 2 ? 'SIGKILL' : 'SIGTERM')
      return { text: 'Stopped process ' + pid + '\n' }
    }
    const bindings = registry.bindings()
    if (command === 'ports' && !args.length) {
      for (const owner of processes.jobs()) {
        if (!bindings.some(binding => binding.owner === owner)) bindings.push({ owner, port: '-' })
      }
      return { text: ['PID\tPORT\tENTRY', ...bindings.map(({ owner, port }) =>
        `${owner.pid}\t${port}\t${owner.entry}`)].join('\n') + '\n' }
    }
    if (bridge && command === 'preview' && args.length === 1) {
      const binding = bindings.find(({ port, tcp }) => !tcp && port === Number(args[0]))
      if (!binding) throw Error('No server on port ' + args[0])
      return { previewURL: await bridge.url(binding), text: 'Previewing port ' + binding.port + '\n' }
    }
    throw Error('Usage: ports | preview <port> | kill [-9] <pid>')
  }

  async function execute(payload) {
    if (payload.control) return control(payload.control, payload.args)
    // node:sqlite is synchronous and may be required by any executable.
    sqliteAssets ??= loadSqlite().catch(error => {
      sqliteAssets = undefined
      throw error
    })
    runtime ??= script(runtimeSource + '\n//# sourceURL=node-runtime.js', true)
    payload.sqlite = await sqliteAssets
    if (pending.cancelled) throw Error('Interrupted')
    if (payload.restartKey) {
      for (const owner of processes.jobs()) {
        if (owner.restartKey === payload.restartKey) await processes.stop(owner.pid)
      }
    }
    return new Promise(resolve => {
      let stop, reloadTimer
      const owner = processes.add(payload.entry)
      owner.force = () => complete({ failed: true, signal: 'SIGKILL', exitCode: 137 })
      owner.restartKey = payload.restartKey
      const notify = event => bridge?.notify(owner, event)
      const vite = viteHost(worker, notify, output)
      owner.connect = vite.connect
      function onAsset(file) {
        if (!vite.contains(file) && !file.includes('/node_modules/')) {
          clearTimeout(reloadTimer)
          reloadTimer = setTimeout(() => notify({ type: 'reload' }), 150)
        }
      }
      const command = pending
      command.cancel = () => {
        command.cancel = undefined
        processes.stop(owner.pid, 'SIGINT')
      }
      function close() {
        vite.close()
        clearTimeout(reloadTimer)
        clearTimeout(timer)
        registry.disconnect(owner)
        stop?.()
      }
      const timer = setTimeout(() => {
        close()
        resolve({ failed: true, text: 'Process timed out' })
      }, commandTimeout)
      let inherited = ''
      function output(text) {
        if (owner.background) print(text)
        else inherited += text
      }

      const supervisor = supervise({
        runtime, worker, registry, owner, output, processes,
        onAsset,
        onRequest: (message, pid) => message.control === 'ps'
          ? control('ps', message.args) : vite.handle(message, pid),
        onListen() {
          if (owner.background) notify({ type: 'reload' })
        },
        onExit(pid, code) {
          vite.close(pid)
          if (owner.watch && code) output('[watch] Waiting for a fix\n')
        },
      })

      async function complete(result) {
        if (command.cancelled && !owner.background) result = { failed: true, text: '^C', exitCode: 130 }
        result.text = inherited + (result.text ?? '')
        inherited = ''
        clearTimeout(timer)
        if (owner.background) {
          if (result.text) print(result.text, result.failed ? 'error' : '')
          close()
          return
        }
        const bindings = registry.bindings(owner)
        if (!result.persistent) close()
        else {
          owner.background = true
          if (owner.watch) result.text += '[watch] Watching ' + payload.cwd + '\n'
          if (!bindings.length) result.text += 'PID ' + owner.pid + (owner.watch ? ' watching files\n' : ' running\n')
          else {
            result.text += `PID ${owner.pid} listening on ${bindings.map(b => b.port).join(', ')}\n`
            const web = bindings.find(binding => !binding.tcp)
            if (bridge && web) try {
              result.previewURL = await bridge.url(web)
              result.text += 'HTTP preview is available in this tab.\n'
            } catch (error) {
              // Other processes can still connect without a preview worker.
              result.text += error.message + '\n'
            }
          }
        }
        command.cancel = undefined
        resolve({ ...owner.build, ...result })
      }
      stop = supervisor.spawn(payload, complete)
    })
  }

  function enqueue(message) {
    return queue = queue.then(() => {
      if (failure) throw failure
      pending = Promise.withResolvers()
      worker.postMessage(message)
      return pending.promise
    })
  }

  function run(command, sources = {}, change) {
    return enqueue({ command, sources, env, change })
  }
  // An editor save needs no copy of the entire project and dependency tree.
  run.sync = sources => enqueue({ sync: true, sources })
  run.watching = () => processes.jobs().some(owner => owner.watch)
  run.interrupt = () => {
    if (!pending) return
    pending.cancelled = true
    worker.postMessage({ interrupt: true })
    pending.cancel?.()
  }
  return run
}
