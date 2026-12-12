export function createPortRegistry(onChange = () => {}) {
  const ports = new Map()
  const channels = new Map()

  function listen(port, owner, channel, pending) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) return { error: 'ERR_SOCKET_BAD_PORT' }
    if (port === 0) {
      port = 49152
      while (port <= 65535 && ports.has(port)) port++
      if (port > 65535) return { error: 'EADDRINUSE' }
    }
    if (ports.has(port)) return { error: 'EADDRINUSE' }
    ports.set(port, { owner, channel, token: crypto.randomUUID(), pending })
    onChange()
    return { port }
  }

  async function request(port, request, token) {
    const binding = ports.get(port)
    if (token !== undefined && token !== binding?.token) {
      return { status: 410, body: 'Preview session ended' }
    }
    if (!binding) return { error: 'ECONNREFUSED' }
    return new Promise(resolve => {
      const { port1, port2 } = new MessageChannel()
      // A handler may never end its response. Bound the lifetime of its reply port.
      const timeout = setTimeout(() => finish({ error: 'ETIMEDOUT' }), 15000)
      const finish = response => {
        clearTimeout(timeout)
        binding.pending.delete(finish)
        port1.close()
        resolve(response)
      }
      binding.pending.add(finish)
      port1.onmessage = ({ data }) => finish(data)
      try {
        binding.channel.postMessage({ type: 'incoming', port, request }, [port2])
      } catch {
        port2.close()
        finish({ error: 'ECONNREFUSED' })
      }
    })
  }

  function attach(channel, owner) {
    const ownedChannels = channels.get(owner) ?? new Map()
    const pending = new Set()
    ownedChannels.set(channel, pending)
    channels.set(owner, ownedChannels)
    channel.onmessage = async ({ data, ports: [reply] }) => {
      const { type, port } = data
      if (type === 'close' && ports.get(port)?.channel === channel) {
        ports.delete(port)
        onChange()
      }
      if (!reply) return
      try {
        if (type === 'listen') reply.postMessage(listen(port, owner, channel, pending))
        if (type === 'request') reply.postMessage(await request(port, data.request))
      } finally {
        reply.close()
      }
    }
  }

  function disconnect(owner) {
    const count = ports.size
    for (const [port, binding] of ports) {
      if (binding.owner === owner) ports.delete(port)
    }
    for (const [channel, pending] of channels.get(owner) ?? []) {
      for (const finish of pending) finish({ error: 'ECONNREFUSED' })
      channel.close()
    }
    channels.delete(owner)
    if (count !== ports.size) onChange()
  }

  function bindings(owner) {
    const list = []
    for (const [port, binding] of ports) {
      if (owner === undefined) list.push({ port, token: binding.token, owner: binding.owner })
      else if (binding.owner === owner) list.push({ port, token: binding.token })
    }
    return list
  }

  return { attach, disconnect, bindings, request }
}
