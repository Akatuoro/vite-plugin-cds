import { inline } from './launch.js'
import { viteHost } from './vite-browser/host.js'
import runtimeSource from 'virtual:node-runtime'
import sqliteURL from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url'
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

export function sqliteModule() {
  return sqliteAssets ??= loadSqlite().catch(error => {
    sqliteAssets = undefined
    throw error
  })
}

export function createJobs({ worker, registry, bridge, print, commandTimeout, inspectDatabases, offlineVite }) {
  const processes = createProcessTable()
  let disposed = false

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

  async function describeJob(owner, cwd, result) {
    if (owner.watch) result.text += '[watch] Watching ' + cwd + '\n'
    const bindings = registry.bindings(owner)
    result.pid = owner.pid
    result.ports = bindings.filter(binding => !binding.tcp).map(binding => binding.port)
    if (!bindings.length) {
      result.text += 'PID ' + owner.pid + (owner.watch ? ' watching files\n' : ' running\n')
      return
    }
    result.text += `PID ${owner.pid} listening on ${bindings.map(b => b.port).join(', ')}\n`
    const web = bindings.find(binding => !binding.tcp)
    if (!bridge || !web) return
    try {
      result.previewURL = await bridge.url(web)
      result.text += 'HTTP preview is available in this tab.\n'
    } catch (error) {
      // Other processes can still connect without a preview worker.
      result.text += error.message + '\n'
    }
  }

  async function execute(payload, signal) {
    if (payload.control) return control(payload.control, payload.args)
    // node:sqlite is synchronous and may be required by any executable.
    runtime ??= script(runtimeSource + '\n//# sourceURL=node-runtime.js', true)
    payload.sqlite = { ...await sqliteModule(), inspect: inspectDatabases }
    signal.throwIfAborted()
    if (payload.restartKey) {
      for (const owner of processes.jobs()) {
        if (owner.restartKey === payload.restartKey) await processes.stop(owner.pid)
      }
      signal.throwIfAborted()
    }
    return new Promise(resolve => {
      let stop, reloadTimer
      const owner = processes.add(payload.entry)
      owner.force = () => complete({ failed: true, signal: 'SIGKILL', exitCode: 137 })
      owner.restartKey = payload.restartKey
      const notify = event => bridge?.notify(owner, event)
      const vite = viteHost(worker, notify, output, offlineVite)
      owner.connect = vite.connect
      function onAsset(file) {
        if (!vite.contains(file) && !file.includes('/node_modules/')) {
          clearTimeout(reloadTimer)
          reloadTimer = setTimeout(() => notify({ type: 'reload' }), 150)
        }
      }
      const interrupt = () => processes.stop(owner.pid, 'SIGINT')
      signal.addEventListener('abort', interrupt, { once: true })
      const detach = () => signal.removeEventListener('abort', interrupt)
      function close() {
        detach()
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
        if (signal.aborted && !owner.background) result = { failed: true, text: '^C', exitCode: 130 }
        result.text = inherited + (result.text ?? '')
        inherited = ''
        clearTimeout(timer)
        if (owner.background) {
          if (!disposed && result.text) print(result.text, result.failed ? 'error' : '')
          close()
          return
        }
        if (result.persistent) {
          owner.background = true
          await describeJob(owner, payload.cwd, result)
          detach()
        } else close()
        resolve({ ...owner.build, ...result })
      }
      stop = supervisor.spawn(payload, complete)
    })
  }

  return {
    execute,
    async stop(pid) {
      if (processes.jobs().some(owner => owner.pid === pid)) await processes.stop(pid)
    },
    databases: () => [...processes.databases],
    watching: () => processes.jobs().some(owner => owner.watch),
    stopAll: processes.dispose,
    dispose() {
      disposed = true
      processes.dispose()
    },
  }
}
