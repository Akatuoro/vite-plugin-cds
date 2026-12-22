import { createFetchBridge } from './fetch-bridge.js'
import { observeRequest } from './traffic.js'

export function createPortRegistry(onChange = () => {}, fetchOrigins, onNetwork) {
  const serveFetch = createFetchBridge(fetchOrigins)
  const ports = new Map()
  const channels = new Map()

  function listen(port, owner, channel, pending, tcp) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) return { error: 'ERR_SOCKET_BAD_PORT' }
    if (port === 0) {
      port = 49152
      while (port <= 65535 && ports.has(port)) port++
      if (port > 65535) return { error: 'EADDRINUSE' }
    }
    const previous = ports.get(port)
    if (previous && (previous.channel || previous.owner !== owner)) return { error: 'EADDRINUSE' }
    ports.set(port, { owner, channel, tcp, token: previous?.token ?? crypto.randomUUID(), pending })
    onChange()
    return { port }
  }

  async function request(port, request, token, signal) {
    signal?.throwIfAborted()
    const complete = onNetwork && observeRequest(onNetwork, port, request, signal ? 'HTTP' : 'Browser')
    const response = await deliver(port, request, token, signal)
    complete?.(response)
    return response
  }

  async function deliver(port, request, token, signal) {
    const binding = ports.get(port)
    if (token !== undefined && token !== binding?.token) {
      return { status: 410, body: 'Preview session ended' }
    }
    if (!binding || binding.tcp) return { error: 'ECONNREFUSED' }
    if (!binding.channel) return { status: 503, body: 'Server restarting' }
    return new Promise(resolve => {
      const { port1, port2 } = new MessageChannel()
      // A handler may never end its response. Bound the lifetime of its reply port.
      const timeout = setTimeout(() => finish({ error: 'ETIMEDOUT' }), 15000)
      const abort = () => finish({ error: 'ABORT_ERR' })
      const finish = response => {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        binding.pending.delete(finish)
        if (response.error) port1.postMessage('abort')
        port1.close()
        resolve(response)
      }
      binding.pending.add(finish)
      signal?.addEventListener('abort', abort, { once: true })
      port1.onmessage = ({ data }) => finish(data)
      try {
        binding.channel.postMessage({ type: 'incoming', port, request }, [port2])
      } catch {
        port2.close()
        finish({ error: 'ECONNREFUSED' })
      }
    })
  }

  function attach(channel, owner, restarting) {
    const ownedChannels = channels.get(owner) ?? new Map()
    const pending = new Set()
    ownedChannels.set(channel, pending)
    channels.set(owner, ownedChannels)
    channel.onmessage = ({ data, ports: [reply] }) => {
      const { type, port } = data
      if (type === 'socket' && ports.get(port)?.channel === channel) {
        ports.get(port).socket = data.enabled
      }
      if (type === 'close' && ports.get(port)?.channel === channel) {
        // A graceful shutdown can close the listener before its worker exits.
        if (restarting?.()) ports.get(port).channel = null
        else {
          ports.delete(port)
          onChange()
        }
      }
      if (!reply) return
      if (type === 'fetch') return serveFetch(data, reply, pending)
      try {
        if (type === 'connect') {
          const binding = ports.get(port)
          if (binding?.channel) {
            binding.channel.postMessage({ type: 'connection', port }, [data.socket])
            reply.postMessage({})
          } else {
            data.socket.close()
            reply.postMessage({ error: 'ECONNREFUSED' })
          }
        }
        if (type === 'listen') reply.postMessage(listen(port, owner, channel, pending, data.tcp))
      } finally {
        reply.close()
      }
    }
  }

  function release(owner, channel, restarting) {
    const owned = channels.get(owner)
    if (channel && !owned?.has(channel)) return
    const count = ports.size
    for (const [port, binding] of ports) {
      if (binding.owner !== owner || (channel && binding.channel !== channel)) continue
      if (restarting) binding.channel = null // Reserve the preview origin across watch restarts.
      else ports.delete(port)
    }
    for (const [current, pending] of owned ?? []) {
      if (channel && current !== channel) continue
      for (const finish of pending) finish({ error: 'ECONNREFUSED' })
      current.close()
      owned.delete(current)
    }
    if (!owned?.size) channels.delete(owner)
    if (count !== ports.size) onChange()
  }

  function bindings(owner) {
    const list = []
    for (const [port, binding] of ports) {
      if (owner !== undefined && owner !== binding.owner) continue
      const entry = { port, token: binding.token }
      if (owner === undefined) entry.owner = binding.owner
      if (binding.tcp) entry.tcp = true
      list.push(entry)
    }
    // Prefer web pages over auxiliary WebSocket endpoints.
    if (owner) list.sort((a, b) => Number(!!ports.get(a.port).socket) - Number(!!ports.get(b.port).socket))
    return list
  }

  function socket(owner, port) {
    const binding = ports.get(port)
    return binding?.owner === owner && binding?.socket && binding.channel
  }

  function upgrade(owner, port, request, client) {
    const server = socket(owner, port)
    if (server) server.postMessage({ type: 'upgrade', port, request }, [client])
    else {
      client.postMessage({ close: true, code: 1006 })
      client.close()
    }
  }

  return { attach, detach: release, disconnect: owner => release(owner), bindings, request, socket, upgrade }
}
