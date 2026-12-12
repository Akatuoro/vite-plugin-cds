// The optional port connects to commands provided by the virtual terminal.
export function childProcess(port) {
  const pending = new Map()
  let nextId = 0
  let notifyIdle
  if (port) {
    port.onmessage = ({ data: { id, text, stdout, stderr, failed } }) => {
      const callback = pending.get(id)
      pending.delete(id)
      if (!pending.size) notifyIdle?.()
      callback?.(failed ? Object.assign(Error(stderr || text), { code: 1 }) : null,
        stdout ?? (failed ? '' : text), stderr ?? (failed ? text : ''))
    }
  }
  const unsupported = () => { throw Error('Spawning processes is unavailable in the browser runtime') }

  return {
    get active() { return pending.size > 0 },
    async idle() {
      if (pending.size) await new Promise(resolve => { notifyIdle = resolve })
    },
    exec(command, callback) {
      if (!port) {
        queueMicrotask(() => callback(Error('Subprocess commands are unavailable in this session'), '', ''))
        return
      }
      const id = nextId++
      pending.set(id, callback)
      port.postMessage({ id, command })
    },
    execSync: unsupported,
    spawn: unsupported,
    spawnSync: unsupported,
  }
}
