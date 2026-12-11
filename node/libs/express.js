import { EventEmitter } from 'events';

class ResponseMock extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.body = undefined;
    this._chunks = [];
    this.finished = false;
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

  json(data) {
    if (!this.headers['content-type']) {
      this.headers['content-type'] = 'application/json';
    }
    return this.end(JSON.stringify(data));
  }

  send(data) {
    if (data === undefined) return this.end('');

    const isBuffer = data instanceof Buffer;
    const isArrayBuffer = data instanceof ArrayBuffer;
    const isView = ArrayBuffer.isView(data);

    if (data === null) {
      return this.end('null');
    }

    if (!isBuffer && !isArrayBuffer && !isView && typeof data === 'object') {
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
    this.finished = true;
    this.emit('finish');
    return this;
  }

  write(chunk) {
    if (chunk === undefined || chunk === null) return this;
    const bytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk)
      : ArrayBuffer.isView(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : null;
    this._chunks.push(bytes ?? String(chunk));
    return this;
  }

  writeHead(statusCode, headers = {}) {
    this.statusCode = statusCode;
    this.set(headers);
    return this;
  }

  setHeader(name, value) { return this.set(name, value); }
  getHeader(name) { return this.headers[name?.toLowerCase()]; }

  get(name) { return this.getHeader(name); }
  get headersSent() { return this.finished || this._chunks.length > 0; }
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

function normalizePath(pathname = '/') {
  if (!pathname.startsWith('/')) return `/${pathname}`;
  return pathname;
}

function matchPath(routePath, requestPath) {
  const params = {};
  if (routePath === '*' || routePath === '/*' || routePath === '/{*splat}') return { matched: true, params };

  const routeSegments = normalizePath(routePath).split('/').filter(Boolean);
  const pathSegments = normalizePath(requestPath).split('/').filter(Boolean);

  if (routeSegments.length !== pathSegments.length) return { matched: false, params };

  for (let i = 0; i < routeSegments.length; i++) {
    const routeSegment = routeSegments[i];
    const pathSegment = pathSegments[i];

    if (routeSegment.startsWith(':')) {
      params[routeSegment.slice(1)] = decodeURIComponent(pathSegment);
      continue;
    }

    if (routeSegment.replace(/\\(.)/g, '$1') !== pathSegment) return { matched: false, params };
  }

  return { matched: true, params };
}

function mountedAt(path, mount) {
  return mount === '/' || path === mount || path.startsWith(mount + '/');
}

class MiniExpress {
  constructor(basePath = '/') {
    this.basePath = normalizePath(basePath);
    this.stack = [];
    this.settings = Object.create(null);
  }

  use(pathOrHandler, ...handlers) {
    const hasPath = typeof pathOrHandler === 'string';
    const path = hasPath ? normalizePath(pathOrHandler).replace(/\/+$/, '') || '/' : '/';
    const fns = hasPath ? handlers : [pathOrHandler, ...handlers];

    for (const fn of fns) {
      const handler = this._mount(fn, path);
      this.stack.push({ type: 'middleware', path, handler });
    }
    return this;
  }

  _wrap(handler) {
    return handler;
  }

  _mount(handler, base) {
    if (typeof handler?.handle === 'function') handler = handler.handle.bind(handler);
    if (Array.isArray(handler)) return handler.map(item => this._mount(item, base));
    if (base === '/') return handler;

    const run = async (req, res, next, error) => {
      const original = { path: req.path, url: req.url, baseUrl: req.baseUrl };
      req.baseUrl += base;
      req.url = normalizePath(req.url.slice(base.length));
      req.path = normalizePath(req.path.slice(base.length));

      const restore = () => Object.assign(req, original);
      const delegate = err => {
        restore();
        return next(err);
      };
      try {
        return error ? await handler(error, req, res, delegate) : await handler(req, res, delegate);
      } finally {
        restore();
      }
    };
    return handler.length === 4
      ? (err, req, res, next) => run(req, res, next, err)
      : (req, res, next) => run(req, res, next);
  }

  _addRoute(method, path, handlers) {
    const wrapped = handlers.map(h => this._wrap(h));
    this.stack.push({ type: 'route', method, path: normalizePath(path), handlers: wrapped });
  }

  get(path, ...handlers) { this._addRoute('GET', path, handlers); return this; }
  disable(name) { this.settings[name] = false; return this; }
  post(path, ...handlers) { this._addRoute('POST', path, handlers); return this; }
  put(path, ...handlers) { this._addRoute('PUT', path, handlers); return this; }
  delete(path, ...handlers) { this._addRoute('DELETE', path, handlers); return this; }
  patch(path, ...handlers) { this._addRoute('PATCH', path, handlers); return this; }
  head(path, ...handlers) { this._addRoute('HEAD', path, handlers); return this; }
  all(path, ...handlers) { this._addRoute('ALL', path, handlers); return this; }

  async handle(request = {}, res = new ResponseMock(), out) {
    const response = res || new ResponseMock();
    request.method = (request.method || 'GET').toUpperCase();
    request.url ??= request.path || '/';
    const url = new URL(request.url, 'http://localhost');
    request.path ??= url.pathname;
    request.originalUrl ??= request.url;
    request.baseUrl ??= '';
    request.protocol ??= url.protocol.slice(0, -1);
    request.headers ??= {};
    request.query ??= Object.fromEntries(url.searchParams);
    request.params ??= {};
    request.app ??= this;
    request.res = response;
    response.req = request;

    request.get = request.get || request.header || ((name) => {
      if (!name) return undefined;
      return request.headers?.[name.toLowerCase()];
    });
    request.header = request.header || request.get;

    const layers = this.stack;
    let idx = 0;

    const finalize = async (err) => {
      if (out) return out(err);
      if (response.finished) return response;
      if (err) {
        response.status(typeof err === 'number' ? err : err.status || err.statusCode || 500);
        const body = err.body || {
          error: {
            message: err.message,
            code: err.code,
            '@Common.numericSeverity': err.numericSeverity,
          },
        };
        response.json(body);
      } else {
        response.status(404).send('Not Found');
      }

      return response;
    };

    const next = async (err) => {
      const layer = layers[idx++];
      if (!layer) return finalize(err);

      if (layer.type === 'middleware') {
        if (!mountedAt(request.path, layer.path)) return next(err);
        return this._runHandlers([layer.handler], request, response, next, err);
      }

      if (layer.type === 'route') {
        if (err) return next(err);
        if (
          layer.method !== 'ALL'
          && layer.method !== request.method
          && !(request.method === 'HEAD' && layer.method === 'GET')
        ) return next();
        const { matched, params } = matchPath(layer.path, request.path);
        if (!matched) return next();
        request.params = params;
        return this._runHandlers(layer.handlers, request, response, next);
      }

      return next();
    };

    await next();
    if (!response.finished && !out) {
      await new Promise((resolve) => response.once('finish', resolve));
    }
    if (request.method === 'HEAD') {
      response.body = undefined;
      response._chunks = [];
    }
    return response;
  }

  async _runHandlers(handlers, req, res, next, err) {
    let i = 0;
    const runner = async (runErr) => {
      if (res.finished) return;
      const handler = handlers[i++];
      if (!handler) return next(runErr);
      if (handler.constructor === Array) {
        await this._runHandlers(handler, req, res, runner, runErr);
      }
      else {
        const isErrorHandler = handler.length === 4;
        if (runErr && !isErrorHandler) return runner(runErr);
        if (!runErr && isErrorHandler) return runner();

        try {
          let continuation;
          const proceed = error => continuation = runner(error);
          await (isErrorHandler ? handler(runErr, req, res, proceed) : handler(req, res, proceed));
          await continuation;
        } catch (error) {
          return runner(error);
        }
      }
    };
    await runner(err);
  }

  listen(port, cb) {
    const server = new EventEmitter();
    server.listening = true;
    server.request = async ({ url, method, headers }) => {
      const response = await this.handle({ url, method, headers });
      return { status: response.statusCode, headers: response.headers, body: response.body };
    };
    server.address = () => server.listening ? { address: 'localhost', port: Number(port) } : null;
    server.close = callback => {
      server.listening = false;
      server.emit('close');
      callback?.();
    };
    if (typeof cb === 'function') cb();
    return server;
  }
}

MiniExpress.application = {};

function express() {
  return new MiniExpress();
}

express.application = {};
express.text = (options = {}) => {
  const encoding = options.encoding || 'utf-8';

  return (req, _res, next) => {
    if (typeof req.body === 'string') return next();

    if (req.body === undefined || req.body === null) {
      req.body = '';
      return next();
    }

    if (req.body instanceof Buffer) {
      req.body = req.body.toString(encoding);
      return next();
    }

    if (ArrayBuffer.isView(req.body)) {
      req.body = Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength).toString(encoding);
      return next();
    }

    if (req.body instanceof ArrayBuffer) {
      req.body = Buffer.from(req.body).toString(encoding);
      return next();
    }

    req.body = String(req.body);
    return next();
  };
};

express.Router = function Router() {
  return new MiniExpress();
};

export default express;
export { express };
export { express as 'module.exports' };
