import { Listener } from './listener.js';
import { createRequestScope } from './async_hooks.js';
import { HTTPParser } from 'http-parser-js';
import { EventEmitter } from './events.js';
import { Readable } from './stream.js';
import { Buffer } from './buffer.js';

function noBody(method, status) {
  return method === 'HEAD' || status === 204 || status === 205 || status === 304;
}

function checkLine(value) {
  if (/[\r\n]/.test(value)) throw TypeError('Invalid HTTP header');
  return value;
}

// A virtual connection carries one HTTP exchange, or changes protocols on
// upgrade. Only the standalone middleware adapter has no socket.
class OutgoingMessage extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = this.connection = socket;
    this.headers = Object.create(null);
    this.finished = this.headersSent = false;
    this.writable = true;
    if (socket) {
      socket.on('timeout', () => this.emit('timeout'));
      socket.on('drain', () => this.emit('drain'));
      socket.once('close', () => this.emit('close'));
    } else this._chunks = [];
  }

  setHeader(name, value) { this.headers[checkLine(name).toLowerCase()] = value; return this; }
  getHeaders() { return { ...this.headers }; }
  getHeader(name) { return this.headers[name.toLowerCase()]; }
  getHeaderNames() { return Object.keys(this.headers); }
  hasHeader(name) { return Object.hasOwn(this.headers, name.toLowerCase()); }
  removeHeader(name) { delete this.headers[name.toLowerCase()]; }
  setTimeout(ms, fn) {
    if (fn) this.once('timeout', fn);
    this.socket.setTimeout(ms);
    return this;
  }
  destroy(error) { this.socket?.destroy(error); return this; }
  get destroyed() { return this.socket?.destroyed ?? false; }
  get writableEnded() { return this.finished; }

  flushHeaders(length) {
    if (this.headersSent) return;
    this.headersSent = true;
    if (!this.socket) return;
    const client = this instanceof ClientRequest;
    this.skipBody = client ? this.hasHeader('upgrade') : noBody(this.req.method, this.statusCode);
    if (!this.hasHeader('connection')) this.setHeader('connection', 'close');
    if (!this.skipBody && !this.hasHeader('content-length') && !this.hasHeader('transfer-encoding')) {
      if (length === undefined) this.setHeader('transfer-encoding', 'chunked');
      else if (!client || length || !['GET', 'HEAD'].includes(this.method)) this.setHeader('content-length', length);
    }
    this.chunked = !this.skipBody && this.getHeader('transfer-encoding')?.toLowerCase() === 'chunked';
    if (this.chunked) this.removeHeader('content-length');
    const first = client ? this.method + ' ' + this.path + ' HTTP/1.1'
      : 'HTTP/1.1 ' + this.statusCode + ' ' + (this.statusMessage || STATUS_CODES[this.statusCode] || 'Unknown');
    const lines = [checkLine(first)];
    for (const [name, value] of Object.entries(this.headers)) {
      for (const item of [].concat(value)) lines.push(name + ': ' + checkLine(item));
    }
    this.socket.write(lines.join('\r\n') + '\r\n\r\n');
  }

  write(chunk, encoding, callback) {
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (this.finished) throw Error('write after end');
    this.flushHeaders();
    if (!this.socket) {
      this._chunks.push(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk);
      if (callback) queueMicrotask(callback);
      return true;
    }
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    if (this.skipBody || !bytes.length) {
      if (callback) queueMicrotask(callback);
      return true;
    }
    if (!this.chunked) return this.socket.write(bytes, callback);
    return this.socket.write(Buffer.concat([Buffer.from(bytes.length.toString(16) + '\r\n'), bytes, Buffer.from('\r\n')]), callback);
  }

  end(data, encoding, callback) {
    if (typeof data === 'function') { callback = data; data = undefined; }
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (this.finished) return this;
    if (callback) this.once('finish', callback);
    this.flushHeaders(data == null ? 0 : Buffer.byteLength(data, encoding));
    if (data != null) this.write(data, encoding);
    this.finished = true;
    this.writable = false;
    const finish = () => this.emit('finish');
    if (!this.socket) {
      this.body = this._collectBody();
      finish();
    } else {
      if (this.chunked) this.socket.write('0\r\n\r\n');
      if (this instanceof ClientRequest) this.socket.write(Buffer.alloc(0), error => { if (!error) finish(); });
      else this.socket.end(finish);
    }
    return this;
  }
}

export class ServerResponse extends OutgoingMessage {
  constructor(req) {
    super(req?.socket);
    this.req = req;
    this.statusCode = 200;
  }

  writeHead(statusCode, statusMessage, headers) {
    this.statusCode = statusCode;
    if (typeof statusMessage === 'string') this.statusMessage = statusMessage;
    else headers = statusMessage;
    for (const [key, value] of Object.entries(headers ?? {})) this.setHeader(key, value);
    this.flushHeaders();
    return this;
  }

  _collectBody() {
    if (this._chunks.length === 0) return this.body;
    if (this._chunks.length === 1) return this._chunks[0];
    if (this._chunks.every(chunk => typeof chunk === 'string')) return this._chunks.join('');
    return Buffer.concat(this._chunks.map(chunk => typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
  }
}

export const METHODS = HTTPParser.methods;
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

let network, net;

export function setNetwork(value, sockets) {
  net = sockets;
  network = value;
}

export class IncomingMessage extends Readable {
  constructor({ url = '/', method = 'GET', headers, body, socket } = {}) {
    super();
    this.url = url;
    this.method = method;
    this.socket = this.connection = socket;
    this.headers = Object.create(null);
    for (const [name, value] of Object.entries(headers ?? {})) this.headers[name.toLowerCase()] = value;
    if (body != null) this.body = body;
    this.complete = false;
  }

  static fromParser(info, socket) {
    const message = new IncomingMessage({ method: METHODS[info.method], url: info.url, socket });
    const { headers } = message;
    for (let i = 0; i < info.headers.length; i += 2) {
      const key = info.headers[i].toLowerCase();
      const value = info.headers[i + 1];
      if (key === 'set-cookie') (headers[key] ??= []).push(value);
      else headers[key] = headers[key] ? headers[key] + ', ' + value : value;
    }
    Object.assign(message, { rawHeaders: info.headers, statusCode: info.statusCode,
      statusMessage: info.statusMessage, httpVersion: info.versionMajor + '.' + info.versionMinor, upgrade: info.upgrade });
    return message;
  }

  _read() { if (this.socket?.isPaused()) this.socket.resume(); }

  destroy(error) { this.socket?.destroy(error); return this; }

  dispatch() {
    if (this.body != null) this.push(Buffer.from(this.body));
    this.complete = true;
    this.push(null);
  }
}

// The same incremental parser consumes requests, responses and upgrades.
// Hand any bytes after the upgrade header to the new protocol untouched.
function receive(socket, type, target) {
  const parser = new HTTPParser(type);
  const client = type === HTTPParser.RESPONSE;
  let message;
  let dispatch = callback => callback();
  function detach() {
    socket.off('data', parse);
    socket.off('end', eof);
    socket.off('error', fail);
    socket.off('close', closed);
  }
  function fail(error) {
    detach();
    if (message) {
      message.aborted = true;
      message.errored = error;
      message.emit('aborted');
      if (message.listenerCount('error')) message.emit('error', error);
      message.push(null);
    } else if (client && !target.aborted) target.emit('error', error);
    else if (!client) target.emit('clientError', error, socket);
    socket.destroy();
  }
  function closed() {
    fail(Object.assign(Error('socket hang up'), { code: 'ECONNRESET' }));
  }
  function eof() {
    const error = parser.finish();
    if (error || !message?.complete) closed();
  }
  parser[HTTPParser.kOnHeadersComplete] = info => {
    message = IncomingMessage.fromParser(info, socket);
    if (info.upgrade) return 2;
    if (client) {
      message.req = target;
      if (!target.emit('response', message)) message.resume();
      return noBody(target.method, info.statusCode);
    }
    const res = new ServerResponse(message);
    message.res = res;
    dispatch = createRequestScope(res);
    dispatch(() => target.emit('request', message, res));
  };
  parser[HTTPParser.kOnBody] = bytes => {
    if (!dispatch(() => message.push(bytes))) socket.pause();
  };
  parser[HTTPParser.kOnMessageComplete] = () => {
    message.complete = true;
    detach();
    if (message.upgrade) return;
    dispatch(() => message.push(null));
    // A complete response ends this one-use connection. Let the transport
    // acknowledge the final bytes before releasing the process handle.
    if (client) queueMicrotask(() => {
      if (socket.isPaused()) socket.resume();
      socket.end(() => socket.destroy());
    });
  };
  function parse(chunk) {
    const offset = parser.execute(chunk);
    if (offset instanceof Error) return fail(offset);
    if (message?.upgrade && !target.emit('upgrade', message, socket, chunk.subarray(offset))) socket.destroy();
  }
  socket.on('data', parse);
  socket.on('end', eof);
  socket.on('error', fail);
  socket.on('close', closed);
}

export class ClientRequest extends OutgoingMessage {
  constructor(options, callback) {
    const { host = 'localhost', hostname = host, port = 80, method = 'GET', path = '/', headers = {} } = options;
    if (options.protocol && options.protocol !== 'http:') throw Error('Only virtual HTTP loopback requests are supported');
    checkLine(method);
    checkLine(path);
    for (const [name, value] of Object.entries(headers)) {
      checkLine(name);
      checkLine(value);
    }
    const socket = (options.createConnection ?? net.connect)({ ...options, host: hostname, port });
    super(socket);
    this.method = method.toUpperCase();
    this.path = path;
    for (const [key, value] of Object.entries(headers)) this.setHeader(key, value);
    if (!this.hasHeader('host')) this.setHeader('host', hostname + (Number(port) === 80 ? '' : ':' + port));
    if (callback) this.once('response', callback);
    if (options.timeout) this.setTimeout(options.timeout);
    if (options.signal) {
      const abort = () => this.destroy(options.signal.reason);
      if (options.signal.aborted) queueMicrotask(abort);
      else options.signal.addEventListener('abort', abort, { once: true });
      this.once('close', () => options.signal.removeEventListener('abort', abort));
    }
    receive(socket, HTTPParser.RESPONSE, this);
    queueMicrotask(() => this.emit('socket', socket));
  }

  abort() {
    this.aborted = true;
    this.emit('abort');
    this.destroy();
  }
}

// Browser fetch owns connection pooling and TLS for external origins.
export class Agent extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.keepAlive = options.keepAlive;
  }
}

class FetchRequest extends OutgoingMessage {
  constructor(url, options, callback) {
    super();
    this.url = url;
    this.method = options.method ?? 'GET';
    this.path = url.pathname + url.search;
    this.controller = new AbortController();
    this.signal = options.signal ? AbortSignal.any([options.signal, this.controller.signal]) : this.controller.signal;
    for (const [key, value] of Object.entries(options.headers ?? {})) this.setHeader(key, value);
    if (callback) this.once('response', callback);
    if (options.timeout) this.setTimeout(options.timeout);
    this.once('finish', () => network.track(() => this.send()));
  }

  _collectBody() {
    if (this._chunks.length) return Buffer.concat(this._chunks.map(chunk => Buffer.from(chunk)));
  }

  setTimeout(ms, fn) {
    if (fn) this.once('timeout', fn);
    clearTimeout(this.timer);
    if (ms) this.timer = setTimeout(() => this.emit('timeout'), ms);
    return this;
  }

  destroy(error) { this.controller.abort(error); return this; }
  abort() { this.aborted = true; this.emit('abort'); this.destroy(); }

  async send() {
    try {
      const response = await network.fetch(this.url, {
        method: this.method, headers: this.headers, body: this.body, signal: this.signal,
      });
      const headers = Object.fromEntries(response.headers);
      // Fetch returns decoded bytes even when the encoding header is visible.
      if (headers['content-encoding']) {
        delete headers['content-encoding'];
        delete headers['content-length'];
      }
      const res = this.res = new IncomingMessage({ headers });
      Object.assign(res, { statusCode: response.status, statusMessage: response.statusText, trailers: {}, req: this });
      this.emit('response', res);
      if (response.body) for await (const chunk of response.body) res.push(Buffer.from(chunk));
      res.complete = true;
      res.push(null);
    } catch (error) {
      if (!this.aborted) (this.res ?? this).emit('error', error);
    } finally {
      clearTimeout(this.timer);
      this.emit('close');
    }
  }
}

function client(protocol, input, options, callback) {
  if (typeof options === 'function') { callback = options; options = undefined; }
  if (typeof input === 'string' || input instanceof URL) {
    const url = new URL(input);
    input = { protocol: url.protocol, hostname: url.hostname, port: url.port, path: url.pathname + url.search };
  }
  const opts = { ...input, ...options };
  if (opts.protocol && opts.protocol !== protocol) throw Error('Invalid protocol: ' + opts.protocol);
  const host = opts.hostname || opts.host || 'localhost';
  if (protocol === 'http:' && (opts.createConnection || !network || network.loopback(host))) {
    return new ClientRequest({ ...opts, port: opts.port || 80 }, callback);
  }
  const url = new URL(protocol + '//' + (host === '::1' ? '[::1]' : host));
  if (opts.port) url.port = opts.port;
  return new FetchRequest(new URL(opts.path || '/', url), opts, callback);
}

export const request = client.bind(null, 'http:');
export const https = {
  Agent, request: client.bind(null, 'https:'),
  get(...args) { return https.request(...args).end(); },
};

export function get(...args) { return request(...args).end(); }

// Adapt Node streams at the Fetch and browser-preview boundaries. A slow
// reader stops the incoming socket via the readable high-water mark.
export function exchange({ body, url, ...options }) {
  return new Promise((resolve, reject) => {
    const req = request({ ...options, path: url }, res => {
      const iterator = res[Symbol.asyncIterator]();
      const stream = noBody(req.method, res.statusCode) ? null : new ReadableStream({
        async pull(controller) {
          const { value, done } = await iterator.next();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel() { res.destroy(); },
      });
      resolve({ status: res.statusCode, headers: res.headers, body: stream });
    });
    req.on('error', reject);
    sendBody(req, body, options.signal).catch(error => req.destroy(error));
  });
}

export async function sendBody(outgoing, body, signal) {
  if (!(body instanceof ReadableStream)) return outgoing.end(body);
  await body.pipeTo(new WritableStream({
    write(chunk) {
      return new Promise((ok, fail) => outgoing.write(chunk, error => error ? fail(error) : ok()));
    },
    close() { outgoing.end(); },
  }), { signal });
}

export class Server extends Listener {
  constructor(callback) {
    super(network, input => exchange({ ...input, createConnection: () => {
      const { port1, port2 } = new MessageChannel();
      this.accept(port1);
      return new net.Socket({ port: port2 });
    } }));
    if (callback) this.on('request', callback);
    this.on('listening', () => this.updateUpgrade());
  }

  updateUpgrade() {
    if (this.listening) network.setUpgrade(this.address().port, this.listenerCount('upgrade') > 0);
  }

  on(event, handler) {
    super.on(event, handler);
    if (event === 'upgrade') this.updateUpgrade();
    return this;
  }

  removeListener(event, handler) {
    super.removeListener(event, handler);
    if (event === 'upgrade') this.updateUpgrade();
    return this;
  }

  accept(port) {
    const socket = new net.Socket({ port });
    this.connected(socket);
    receive(socket, HTTPParser.REQUEST, this);
  }
}

export function createVirtualServer(callback) {
  if (network) return new Server(callback);
}

export function createServer(options, callback) {
  return new Server(typeof options === 'function' ? options : callback);
}

export default { createServer, request, get, setNetwork, STATUS_CODES, METHODS, IncomingMessage, ServerResponse, Server, ClientRequest };
