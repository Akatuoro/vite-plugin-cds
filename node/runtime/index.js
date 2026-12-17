import runtimeSource from 'virtual:node-runtime'
import sqliteURL from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url'
import { createPortRegistry } from './ports.js'
import { previewBridge } from './preview.js'
import { script } from './scripts.js'

const sandboxFrame = navigator.vendor === 'Apple Computer, Inc.'
// Chrome can reject blob:null imports from an opaque worker on HTTPS.
// Use data URLs for both SQLite and project modules without changing the launcher origin.
const inline = sandboxFrame || location.protocol === 'https:'
const scheme = inline ? 'data:' : 'blob:'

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

export function createRuntime({ print = console.log, preview, env, onFiles } = {}) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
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
      data.reply.postMessage(await execute(data.execute, data.subprocess))
    } catch (error) {
      data.reply.postMessage({ text: error.message, failed: true })
    } finally {
      data.reply.close()
    }
  }

  const registry = createPortRegistry(() => bridge?.sync())
  const bridge = preview && previewBridge(registry, preview)
  const processes = new Map()
  let nextPid = 1

  async function control(command, args) {
    const bindings = registry.bindings()
    if (command === 'ports' && !args.length) {
      return { text: ['PID\tPORT\tENTRY', ...bindings.map(({ owner, port }) =>
        `${owner.pid}\t${port}\t${owner.entry}`)].join('\n') + '\n' }
    }
    if (command === 'kill' && args.length === 1) {
      const owner = processes.get(Number(args[0]))
      if (!owner) throw Error('No such process: ' + args[0])
      owner.close()
      return { text: 'Stopped process ' + owner.pid + '\n' }
    }
    if (bridge && command === 'preview' && args.length === 1) {
      const binding = bindings.find(({ port }) => port === Number(args[0]))
      if (!binding) throw Error('No server on port ' + args[0])
      return { previewURL: await bridge.url(binding), text: 'Previewing port ' + binding.port + '\n' }
    }
    throw Error('Usage: ports | preview <port> | kill <pid>')
  }

  async function execute(payload, subprocess) {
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
      for (const owner of processes.values()) {
        if (owner.restartKey === payload.restartKey) owner.close()
      }
    }
    return new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.hidden = true
      // Chrome requires a same-origin bootstrap for shared memory. Only the
      // trusted launcher runs here. The data: worker has an opaque origin.
      if (sandboxFrame) frame.sandbox = 'allow-scripts'
      const channel = new MessageChannel()
      const network = new MessageChannel()
      const owner = { pid: nextPid++, entry: payload.entry, restartKey: payload.restartKey, close }
      const disk = new MessageChannel()
      worker.postMessage({ pid: owner.pid, port: disk.port1 }, [disk.port1])
      registry.attach(network.port1, owner)
      const command = pending
      command.cancel = () => {
        close()
        resolve({ failed: true, text: '^C', exitCode: 130 })
      }
      function close() {
        clearTimeout(timer)
        worker.postMessage({ pid: owner.pid })
        processes.delete(owner.pid)
        registry.disconnect(owner)
        channel.port1.close()
        frame.remove()
      }
      const timer = setTimeout(() => {
        close()
        resolve({ failed: true, text: 'Process timed out' })
      }, 15000)
      channel.port1.onmessage = async ({ data: result }) => {
        // Compilation can be requested long after a server starts listening.
        if (result.compile && result.reply instanceof MessagePort) {
          worker.postMessage({ compile: result.compile, inline, reply: result.reply }, [result.reply])
          return
        }
        if (result.output !== undefined) return print(result.output)
        clearTimeout(timer)
        if (processes.has(owner.pid)) {
          if (result.text) print(result.text, result.failed ? 'error' : '')
          close()
          return
        }
        const bindings = registry.bindings(owner)
        if (!result.listening || !bindings.length) {
          close()
        } else {
          processes.set(owner.pid, owner)
          result.text += `PID ${owner.pid} listening on ${bindings.map(b => b.port).join(', ')}\n`
          if (bridge) try {
            result.previewURL = await bridge.url(bindings[0])
            result.text += 'HTTP preview is available in this tab.\n'
          } catch (error) {
            // Other processes can still connect without a preview worker.
            result.text += error.message + '\n'
          }
        }
        command.cancel = undefined
        resolve(result)
      }
      frame.onload = () => frame.contentWindow.postMessage(
        { runtime, payload: { ...payload, inline, subprocess, networkPort: network.port2, disk: disk.port2 } }, sandboxFrame ? '*' : location.origin,
        [channel.port2, disk.port2, network.port2, ...(subprocess ? [subprocess] : [])],
      )
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${scheme}; worker-src data:">
        <script>
        onmessage = ({ source, data, ports: [port, ...transfers] }) => {
          if (source !== parent) return
          onmessage = null
          const worker = new Worker(data.runtime)
          worker.onmessage = event => port.postMessage(event.data, event.ports)
          worker.onerror = event => port.postMessage({ failed: true, text: event.message || 'This browser could not start the Node sandbox. Try Chromium.' })
          worker.postMessage(data.payload, transfers)
        }
        </script>`
      document.body.append(frame)
    })
  }

  function run(command, sources = {}, change) {
    return queue = queue.then(() => {
      if (failure) throw failure
      pending = Promise.withResolvers()
      worker.postMessage({ command, sources, env, change })
      return pending.promise
    })
  }

  run.interrupt = () => {
    if (!pending) return
    pending.cancelled = true
    worker.postMessage({ interrupt: true })
    pending.cancel?.()
  }
  return run
}
