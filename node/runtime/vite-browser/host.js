import { startVite } from './server.js'

// One instance per middleware mount. A config edit replaces only the Vite
// worker, keeping the Node listener and the preview's origin intact.
export function viteHost(worker, notify, output, offlineVite) {
  const mounts = new Map()
  function stop(key) {
    const mount = mounts.get(key)
    if (!mount) return
    mounts.delete(key)
    mount.server.close()
    worker.postMessage({ pid: mount.pid })
  }
  async function start(key, processId, { root, base, options }) {
    stop(key)
    const disk = new MessageChannel()
    const pid = 'vite-' + crypto.randomUUID()
    worker.postMessage({ pid, port: disk.port1, isolated: true }, [disk.port1])
    const server = startVite(root, disk.port2, base, options, offlineVite)
    mounts.set(key, { server, processId, pid, root, base, options })
    return server.ready
  }
  return {
    close(processId) {
      for (const [key, mount] of mounts) {
        if (processId === undefined || mount.processId === processId) stop(key)
      }
    },
    contains(file) {
      return [...mounts.values()].some(mount => file.startsWith(mount.root + '/'))
    },
    connect(base, port) {
      const mount = [...mounts.values()].find(mount => mount.base === base)
      if (mount) mount.server.connect(port)
      else port.close()
    },
    async handle({ vite }, processId) {
      const key = processId + ':' + vite.base
      if (vite.action === 'start') {
        const info = await start(key, processId, vite)
        output('[watch] Vite preview at ' + vite.base + '\n')
        return info
      }
      const mount = mounts.get(key)
      if (!mount) throw Error('Vite server is closed')
      if (vite.action === 'request') return { asset: await mount.server.request(vite.input) }
      if (vite.action === 'close') stop(key)
      if (vite.action === 'change') {
        if (vite.files.some(file => /^vite\.config\.[cm]?[jt]s$/.test(file.slice(mount.root.length + 1)))) {
          await start(key, processId, mount)
          notify({ type: 'reload', base: mount.base })
        } else await mount.server.change(vite.files)
      }
      return {}
    },
  }
}
