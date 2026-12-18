import { EventEmitter } from './events.js';

export class ServerResponse extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.body = undefined;
    this._chunks = [];
    this.finished = false;
    this.headersSent = false;
  }

  status(code) {
    this.statusCode = code;
    return this;
  }

  set(field, value) {
    if (typeof field === 'string') {
      this.headers[field.toLowerCase()] = value;
    } else if (field && typeof field === 'object') {
      for (const [k, v] of Object.entries(field)) {
        this.headers[k.toLowerCase()] = v;
      }
    }
    return this;
  }

  append(field, value) {
    const previous = this.get(field);
    return this.set(field, previous === undefined ? value : [].concat(previous, value));
  }

  json(data) {
    if (!this.headers['content-type']) {
      this.headers['content-type'] = 'application/json';
    }
    return this.end(JSON.stringify(data));
  }

  send(data) {
    if (data === undefined) return this.end('');

    const isArrayBuffer = data instanceof ArrayBuffer;
    const isView = ArrayBuffer.isView(data);

    if (data === null) {
      return this.end('null');
    }

    if (!isArrayBuffer && !isView && typeof data === 'object') {
      if (!this.headers['content-type']) {
        this.headers['content-type'] = 'application/json';
      }
      return this.end(JSON.stringify(data));
    }

    if (!this.getHeader('content-type')) {
      this.set('Content-Type', typeof data === 'string' ? 'text/html; charset=utf-8' : 'application/octet-stream');
    }
    return this.end(data);
  }

  end(data) {
    if (data !== undefined) this.write(data);
    this.body = this._collectBody();
    this.headersSent = true;
    this.finished = true;
    this.emit('finish');
    return this;
  }

  write(chunk) {
    if (chunk === undefined || chunk === null) return this;
    this.headersSent = true;
    const bytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk)
      : ArrayBuffer.isView(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : null;
    this._chunks.push(bytes ?? String(chunk));
    return this;
  }

  writeHead(statusCode, statusMessage, headers) {
    this.statusCode = statusCode;
    this.set(typeof statusMessage === 'string' ? headers : statusMessage);
    this.headersSent = true;
    return this;
  }

  setHeader(name, value) { return this.set(name, value); }
  getHeaders() { return { ...this.headers }; }
  getHeader(name) { return this.headers[name?.toLowerCase()]; }
  hasHeader(name) { return Object.hasOwn(this.headers, name.toLowerCase()); }
  removeHeader(name) { delete this.headers[name.toLowerCase()]; }

  get(name) { return this.getHeader(name); }
  redirect(status, location) {
    if (location === undefined) [status, location] = [302, status];
    return this.status(status).set('Location', location).end();
  }
  sendStatus(code) { return this.status(code).end(); }

  _collectBody() {
    if (this._chunks.length === 0) return this.body;
    if (this._chunks.length === 1) return this._chunks[0];
    if (this._chunks.every(chunk => typeof chunk === 'string')) return this._chunks.join('');
    const encoder = new TextEncoder();
    const chunks = this._chunks.map(chunk => typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
    const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }
}

export const STATUS_CODES = {
  100: 'Continue', 101: 'Switching Protocols', 102: 'Processing', 103: 'Early Hints',
  200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information',
  204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status',
  208: 'Already Reported', 226: 'IM Used',
  300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
  304: 'Not Modified', 305: 'Use Proxy', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable',
  407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict',
  410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large',
  414: 'URI Too Long', 415: 'Unsupported Media Type', 416: 'Range Not Satisfiable',
  417: 'Expectation Failed', 418: "I'm a Teapot", 421: 'Misdirected Request',
  422: 'Unprocessable Entity', 423: 'Locked', 424: 'Failed Dependency', 425: 'Too Early',
  426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests',
  431: 'Request Header Fields Too Large', 451: 'Unavailable For Legal Reasons',
  500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway',
  503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported',
  506: 'Variant Also Negotiates', 507: 'Insufficient Storage', 508: 'Loop Detected',
  509: 'Bandwidth Limit Exceeded', 510: 'Not Extended', 511: 'Network Authentication Required',
};

let network;

export function setNetwork(value) {
  network = value;
}

export class IncomingMessage extends EventEmitter {
  constructor({ url = '/', method = 'GET', headers, body } = {}) {
    super();
    this.url = url;
    this.method = method;
    this.headers = Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    this.body = body;
    this.complete = false;
  }

  setEncoding(encoding) {
    this.encoding = encoding;
    return this;
  }

  *#chunks() {
    if (this.body == null) return;
    if (this.encoding && typeof this.body === 'string') {
      if (this.body.length) yield this.body;
      return;
    }

    let bytes = this.body;
    if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
    else if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!bytes.length) return;
    if (this.encoding) yield new TextDecoder(this.encoding).decode(bytes);
    else yield globalThis.Buffer?.from(bytes) ?? bytes;
  }

  async *[Symbol.asyncIterator]() {
    yield* this.#chunks();
  }

  dispatch() {
    for (const chunk of this.#chunks()) this.emit('data', chunk);
    this.complete = true;
    this.emit('end');
  }
}

class Server extends EventEmitter {
  #binding;
  #request;

  constructor(request) {
    super();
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
    const binding = this.#binding = { network, host: typeof host === 'string' ? host : 'localhost', callback };

    if (callback) this.once('listening', callback);
    if (!binding.network) throw new Error('HTTP servers require a virtual network');
    // Dispatch events outside the promise chain so uncaught listener errors
    // reach the worker's error handler before the process can exit.
    binding.network.listen(number, this.#request).then(assignedPort => queueMicrotask(() => {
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
    queueMicrotask(() => {
      this.#binding = undefined;
      this.emit('close');
    });
  }
}

export function createVirtualServer(request) {
  if (network) return new Server(request);
}

export function createServer(options, callback) {
  const server = new Server(request => new Promise((resolve, reject) => {
    const req = new IncomingMessage(request);
    const res = new ServerResponse();
    res.req = req;
    res.once('finish', () => resolve({
      status: res.statusCode,
      headers: res.headers,
      body: req.method === 'HEAD' || [204, 205, 304].includes(res.statusCode) ? undefined : res.body,
    }));

    server.emit('request', req, res);
    queueMicrotask(() => {
      try {
        req.dispatch();
      } catch (error) {
        reject(error);
      }
    });
  }));
  const listener = typeof options === 'function' ? options : callback;
  if (listener) server.on('request', listener);
  return server;
}

export default { createServer, setNetwork, STATUS_CODES };
