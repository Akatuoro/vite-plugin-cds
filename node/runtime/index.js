import runtime from 'virtual:node-runtime'
import sqliteURL from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url'
import { createPortRegistry } from './ports.js'
import { previewBridge } from './preview.js'

// The opaque worker cannot fetch assets. Keep the original bytes in this tab
// so a fresh in-memory database can also be started while offline.
let sqliteAssets
async function loadSqlite() {
  const [{ default: source }, response] = await Promise.all([
    import('virtual:sqlite-driver'), fetch(sqliteURL),
  ])
  if (!response.ok) throw Error('Could not load SQLite WASM: ' + response.status)
  return { source, wasmBinary: await response.arrayBuffer() }
}

export function createRuntime({ print = console.log, preview, env } = {}) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  let queue = Promise.resolve()
  let pending
  let failure
  worker.onerror = event => {
    failure = Error(event.message || 'Runtime worker stopped')
    pending?.reject(failure)
  }
  worker.onmessage = async ({ data }) => {
    if (!data.execute) return pending.resolve(data)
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
    payload.sqlite = await sqliteAssets
    if (payload.restartKey) {
      for (const owner of processes.values()) {
        if (owner.restartKey === payload.restartKey) owner.close()
      }
    }
    return new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.hidden = true
      frame.sandbox = 'allow-scripts'
      const channel = new MessageChannel()
      const network = new MessageChannel()
      const owner = { pid: nextPid++, entry: payload.entry, restartKey: payload.restartKey, close }
      registry.attach(network.port1, owner)
      function close() {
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
          worker.postMessage({ compile: result.compile, reply: result.reply }, [result.reply])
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
        resolve(result)
      }
      frame.onload = () => frame.contentWindow.postMessage(
        { runtime, payload, subprocess, networkPort: network.port2 }, '*',
        [channel.port2, network.port2, ...(subprocess ? [subprocess] : [])],
      )
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
        <script>
        onmessage = ({ data, ports: [port] }) => {
          const url = URL.createObjectURL(new Blob([data.runtime], { type: 'text/javascript' }))
          const worker = new Worker(url)
          worker.onmessage = event => port.postMessage(event.data, event.ports)
          worker.onerror = event => port.postMessage({ failed: true, text: event.message })
          const { subprocess, networkPort } = data
          worker.postMessage({ ...data.payload, subprocess, networkPort }, [networkPort, ...(subprocess ? [subprocess] : [])])
        }
        </script>`
      document.body.append(frame)
    })
  }

  return function run(command, sources = {}) {
    return queue = queue.then(() => {
      if (failure) throw failure
      pending = Promise.withResolvers()
      worker.postMessage({ command, sources, env })
      return pending.promise
    })
  }
}
