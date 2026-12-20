import { connect as connectPreview } from '/__reload.js'

// Scoped to the Vite client module. Application WebSockets are unaffected.
class WebSocket extends EventTarget {
  OPEN = 1
  readyState = 0
  constructor() {
    super()
    const base = new URL('../', import.meta.url).pathname
    const { port1, port2 } = new MessageChannel()
    this.port = port1
    port1.onmessage = ({ data }) => {
      if (data.type === 'connected') {
        this.readyState = this.OPEN
        this.dispatchEvent(new Event('open'))
      }
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
    }
    connectPreview(base, port2)
    addEventListener('pagehide', () => this.close(), { once: true })
  }
  send(data) {
    const payload = JSON.parse(data)
    if (payload.type !== 'ping') this.port.postMessage(payload)
  }
  close() {
    this.readyState = 3
    this.port.postMessage('close')
    this.port.close()
  }
}
