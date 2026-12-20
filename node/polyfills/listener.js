import { EventEmitter } from './events.js';

export class Listener extends EventEmitter {
  #binding;
  #network;
  #connections = new Set();
  #request;

  constructor(network, request) {
    super();
    this.#network = network;
    this.#request = request;
  }

  get listening() {
    return this.#binding?.port !== undefined && !this.#binding.closing;
  }

  address() {
    if (!this.listening) return null;
    const { host: address, port } = this.#binding;
    return { address, family: address.includes(':') ? 'IPv6' : 'IPv4', port };
  }

  listen(port, ...args) {
    if (this.#binding) throw Object.assign(new Error('Server is already listening'), { code: 'ERR_SERVER_ALREADY_LISTEN' });
    const callback = [port, ...args].findLast(arg => typeof arg === 'function');
    const host = (typeof port === 'object' && port !== null ? port.host : args[0]) ?? 'localhost';
    const requestedPort = typeof port === 'object' && port !== null ? port.port : port;
    const number = Number(typeof requestedPort === 'function' ? 0 : requestedPort ?? 0);
    if (!Number.isInteger(number) || number < 0 || number > 65535) {
      throw Object.assign(new RangeError('Invalid port: ' + requestedPort), { code: 'ERR_SOCKET_BAD_PORT' });
    }
    const binding = this.#binding = { network: this.#network, host: typeof host === 'string' ? host : 'localhost', callback };

    if (callback) this.once('listening', callback);
    if (!binding.network) throw new Error('Servers require a virtual network');
    // Dispatch events outside the promise chain so uncaught listener errors
    // reach the worker's error handler before the process can exit.
    binding.network.listen(number, this.#request, port => this.accept(port)).then(assignedPort => queueMicrotask(() => {
      binding.port = assignedPort;
      if (binding.closing) this.#close(binding);
      else this.emit('listening');
    }), error => queueMicrotask(() => {
      this.#binding = undefined;
      if (callback) this.off('listening', callback);
      if (binding.closing) this.emit('close');
      else this.emit('error', error);
    }));

    return this;
  }

  connected(socket) {
    this.#connections.add(socket);
    socket.once('close', () => {
      this.#connections.delete(socket);
      if (this.#binding?.closing) this.#drained();
    });
    this.emit('connection', socket);
  }

  getConnections(callback) { queueMicrotask(() => callback(null, this.#connections.size)); }

  closeAllConnections() {
    for (const socket of this.#connections) socket.destroy();
  }

  close(callback) {
    const binding = this.#binding;
    if (!binding) {
      if (callback) queueMicrotask(() => callback.call(this, Object.assign(new Error('Server is not running'), { code: 'ERR_SERVER_NOT_RUNNING' })));
      return this;
    }
    if (callback) this.once('close', callback);
    if (binding.closing) return this;
    binding.closing = true;
    if (binding.callback) this.off('listening', binding.callback);
    if (binding.port !== undefined) this.#close(binding);
    return this;
  }

  #close(binding) {
    binding.network.close(binding.port);
    this.#drained();
  }

  #drained() {
    if (this.#connections.size) return;
    queueMicrotask(() => {
      this.#binding = undefined;
      this.emit('close');
    });
  }
}
