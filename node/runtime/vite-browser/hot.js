import { EventEmitter } from '../../polyfills/events.js'

// Vite owns the protocol and listener normalization. Each preview supplies
// a dedicated MessagePort, so replies can target the originating client.
export function hotTransport() {
  const events = new EventEmitter()
  const clients = new Set()
  const transport = {
    on: events.on.bind(events),
    off: events.off.bind(events),
    send(payload) {
      for (const client of clients) client.send(payload)
    },
  }
  function connect(port) {
    const client = {
      send(payload, data) {
        port.postMessage(typeof payload === 'string' ? { type: 'custom', event: payload, data } : payload)
      },
    }
    clients.add(client)
    port.onmessage = ({ data }) => {
      if (data === 'close') {
        clients.delete(client)
        port.close()
        events.emit('disconnect', client)
      } else if (data?.type === 'custom' && typeof data.event === 'string') {
        events.emit(data.event, data.data, client)
      }
    }
    client.send({ type: 'connected' })
    events.emit('connection', client)
  }
  return {
    connect, transport,
    plugin: {
      name: 'browser:hot',
      enforce: 'pre',
      configureServer(server) {
        // With sockets disabled, expose the client environment's hot channel
        // through Vite's traditional plugin API as well.
        const hot = server.environments.client.hot
        for (const method of ['on', 'off', 'send']) server.ws[method] = hot[method]
        Object.defineProperty(server.ws, 'clients', { get: () => clients })
      },
    },
  }
}
