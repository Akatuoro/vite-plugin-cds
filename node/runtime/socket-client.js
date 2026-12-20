// Loaded before application scripts on pages with virtual WebSocket servers.
;(() => {
  const routes = new Map()
  for (const [port, origin] of JSON.parse(decodeURIComponent(document.currentScript.dataset.routes))) {
    routes.set(new URL(origin).host, port)
    for (const host of ['localhost', '127.0.0.1', '[::1]']) routes.set(host + ':' + port, port)
  }
  const Native = window.WebSocket
  class VirtualSocket extends EventTarget {
    readyState = Native.CONNECTING
    binaryType = 'blob'
    bufferedAmount = 0
    protocol = ''
    extensions = ''

    constructor(url, protocols) {
      super()
      const target = new URL(url, location.href)
      const port = routes.get(target.host)
      if (!port) return new Native(url, protocols)
      this.url = target.href
      const { port1, port2 } = new MessageChannel()
      this.channel = port1
      port1.onmessage = ({ data }) => {
        if (data.open) {
          this.protocol = data.protocol
          this.readyState = Native.OPEN
          this.dispatchEvent(new Event('open'))
        } else if (data.close) {
          this.close(data.code, data.reason)
        } else {
          const message = typeof data.message === 'string' ? data.message
            : this.binaryType === 'blob' ? new Blob([data.message]) : new Uint8Array(data.message).buffer
          this.dispatchEvent(new MessageEvent('message', { data: message }))
        }
      }
      navigator.serviceWorker.controller.postMessage({
        type: 'preview-socket', port, protocols, url: target.pathname + target.search,
      }, [port2])
      addEventListener('pagehide', () => this.close(), { once: true })
    }

    send(message) {
      if (this.readyState !== Native.OPEN) throw new DOMException('Socket is not open', 'InvalidStateError')
      this.channel.postMessage({ message })
    }

    close(code = 1000, reason = '') {
      if (this.readyState === Native.CLOSED) return
      this.readyState = Native.CLOSED
      this.channel.postMessage({ close: true, code, reason })
      this.channel.close()
      this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean: code === 1000 }))
    }
  }
  for (const type of ['open', 'message', 'close', 'error']) {
    Object.defineProperty(VirtualSocket.prototype, 'on' + type, {
      set(fn) {
        this.removeEventListener(type, this['_' + type])
        this['_' + type] = fn
        if (fn) this.addEventListener(type, fn)
      },
      get() { return this['_' + type] ?? null },
    })
  }
  for (const key of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) {
    VirtualSocket[key] = VirtualSocket.prototype[key] = Native[key]
  }
  window.WebSocket = VirtualSocket
})()
