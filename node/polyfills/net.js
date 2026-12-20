import { Duplex } from './stream.js'
import { Listener } from './listener.js'
import { Buffer } from './buffer.js'

export const isIPv4 = value => typeof value === 'string' && value.split('.').length === 4 &&
  value.split('.').every(part => /^(0|[1-9]\d{0,2})$/.test(part) && +part < 256)
export const isIPv6 = value => typeof value === 'string' && value.includes(':') &&
  !/[\[\]]/.test(value) && URL.canParse('http://[' + value.split('%')[0] + ']/')
export const isIP = value => isIPv4(value) ? 4 : isIPv6(value) ? 6 : 0

// Each process binds its socket classes to its own virtual network.
export function createNet(network) {
  class Socket extends Duplex {
    constructor({ port, ...options } = {}) {
      super({ allowHalfOpen: false, ...options })
      this.remoteAddress = this.localAddress = '127.0.0.1'
      this.bytesRead = this.bytesWritten = 0
      if (port) this.attach(port)
    }

    connect(options, ...args) {
      const { port, host = 'localhost' } = typeof options === 'object'
        ? options : { port: options, host: typeof args[0] === 'string' ? args[0] : undefined }
      const callback = args.find(arg => typeof arg === 'function')
      if (callback) this.once('connect', callback)
      this.connecting = true
      this.remotePort = Number(port)
      this.refreshTimeout()
      network.connect(host, Number(port)).then(channel => {
        if (this.destroyed) return channel.close()
        this.attach(channel)
        this.connecting = false
        this.emit('connect')
        this.emit('ready')
      }, error => this.destroy(error))
      return this
    }

    attach(port) {
      this.port = port
      port.addEventListener('close', () => this.destroy())
      network.retain(this)
      port.onmessage = ({ data }) => {
        if (this.destroyed) return
        this.refreshTimeout()
        if (data === 'ack') {
          const done = this.pending
          this.pending = undefined
          done?.()
        } else if (data === 'end') this.push(null)
        else if (data === 'close') this.destroy()
        else {
          this.bytesRead += data.byteLength
          if (this.push(Buffer.from(data))) port.postMessage('ack')
          else this.blocked = true
        }
      }
    }

    // Only acknowledge another write when the reader has buffer space.
    _read() {
      if (this.blocked) {
        this.blocked = false
        this.port.postMessage('ack')
      }
    }

    _write(chunk, encoding, done) {
      if (this.connecting) return this.once('connect', () => this._write(chunk, encoding, done))
      if (!this.port) return done(Object.assign(Error('Socket is not connected'), { code: 'ENOTCONN' }))
      if (!chunk.length) return done()
      this.refreshTimeout()
      this.bytesWritten += chunk.length
      // Bound the bytes in flight even when the caller writes a large file.
      // Copy each slice so structured clone doesn't copy its entire backing store.
      let offset = 0
      const send = () => {
        const part = chunk.slice(offset, offset + 65536)
        offset += part.length
        this.pending = offset === chunk.length ? done : send
        this.port.postMessage(part, [part.buffer])
      }
      send()
    }

    _final(done) {
      if (this.connecting) return this.once('connect', () => this._final(done))
      this.port?.postMessage('end')
      done()
    }

    _destroy(error, done) {
      clearTimeout(this.timer)
      this.pending = undefined
      this.port?.postMessage('close')
      this.port?.close()
      done(error)
    }

    setTimeout(ms, callback) {
      this.timeout = ms
      if (callback) this.once('timeout', callback)
      this.refreshTimeout()
      return this
    }

    refreshTimeout() {
      clearTimeout(this.timer)
      if (this.timeout > 0) this.timer = setTimeout(() => this.emit('timeout'), this.timeout)
    }

    setNoDelay() { return this }
  }

  class Server extends Listener {
    constructor(options, callback) {
      super(network)
      this.allowHalfOpen = options?.allowHalfOpen ?? false
      const listener = typeof options === 'function' ? options : callback
      if (listener) this.on('connection', listener)
    }
    accept(port) { this.connected(new Socket({ port, allowHalfOpen: this.allowHalfOpen })) }
  }

  const connect = (...args) => new Socket().connect(...args)
  return { Server, Socket, createServer: (...args) => new Server(...args), connect, createConnection: connect, isIP, isIPv4, isIPv6 }
}
