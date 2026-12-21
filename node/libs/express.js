import fs from '../polyfills/fs/index.js';
import path from '../polyfills/path.js';
import { Buffer } from '../polyfills/buffer.js';
import { buffer } from '../polyfills/stream/consumers.js';
import { EventEmitter } from '../polyfills/events.js';
import { createVirtualServer, IncomingMessage, ServerResponse } from '../polyfills/http.js';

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

function mountMatcher(pattern) {
  const mount = normalizePath(pattern).replace(/\/+$/, '') || '/';
  if (mount.includes('/:')) {
    const count = mount.split('/').length;
    return path => {
      const base = path.split('/').slice(0, count).join('/');
      const { matched, params } = matchPath(mount, base);
      if (matched) return { base, params };
    };
  }
  if (!mount.includes('*')) {
    return path => mount === '/' || path === mount || path.startsWith(mount + '/') ? mount : undefined;
  }
  const segments = mount.split('/').map(part =>
    /^\*\w*$/.test(part) ? '.+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp('^' + segments.join('/') + '(?=/|$)');
  return path => regex.exec(path)?.[0];
}

class ExpressResponse extends ServerResponse {
  status(code) {
    this.statusCode = code;
    return this;
  }

  set(field, value) {
    if (typeof field === 'string') return this.setHeader(field, value);
    for (const [key, item] of Object.entries(field ?? {})) this.setHeader(key, item);
    return this;
  }

  append(field, value) {
    const previous = this.get(field);
    return this.set(field, previous === undefined ? value : [].concat(previous, value));
  }

  json(data) {
    if (!this.get('content-type')) this.set('Content-Type', 'application/json');
    return this.end(JSON.stringify(data));
  }

  send(data) {
    if (data === undefined) return this.end('');
    if (data === null) return this.end('null');
    if (typeof data === 'object' && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return this.json(data);
    if (!this.getHeader('content-type')) {
      this.set('Content-Type', typeof data === 'string' ? 'text/html; charset=utf-8' : 'application/octet-stream');
    }
    return this.end(data);
  }

  get(name) { return this.getHeader(name); }
  redirect(status, location) {
    if (location === undefined) [status, location] = [302, status];
    return this.status(status).set('Location', location).end();
  }
  sendStatus(code) { return this.status(code).end(); }
}

class MiniExpress {
  constructor(basePath = '/') {
    this.basePath = normalizePath(basePath);
    this.stack = [];
    this.settings = Object.create(null);
  }

  use(pathOrHandler, ...handlers) {
    const paths = Array.isArray(pathOrHandler) ? pathOrHandler : [pathOrHandler];
    const hasPath = typeof paths[0] === 'string';
    const mounts = (hasPath ? paths : ['/']).map(mountMatcher);
    const fns = hasPath ? handlers : [pathOrHandler, ...handlers];
    for (const handle of fns.flat(Infinity)) this.stack.push({ type: 'middleware', mounts, handle });
    return this;
  }

  _mount(handler, match) {
    const { base, params } = typeof match === 'string' ? { base: match, params: {} } : match;
    if (typeof handler?.handle === 'function') handler = handler.handle.bind(handler);
    if (Array.isArray(handler)) return handler.map(item => this._mount(item, match));
    if (base === '/') return handler;

    const run = async (req, res, next, error) => {
      const original = { path: req.path, url: req.url, baseUrl: req.baseUrl, params: req.params };
      req.params = params;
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
    this.stack.push({ type: 'route', method, path: normalizePath(path), handle: handlers[0], handlers });
  }

  get(path, ...handlers) { this._addRoute('GET', path, handlers); return this; }
  disable(name) { this.settings[name] = false; return this; }
  post(path, ...handlers) { this._addRoute('POST', path, handlers); return this; }
  put(path, ...handlers) { this._addRoute('PUT', path, handlers); return this; }
  delete(path, ...handlers) { this._addRoute('DELETE', path, handlers); return this; }
  patch(path, ...handlers) { this._addRoute('PATCH', path, handlers); return this; }
  head(path, ...handlers) { this._addRoute('HEAD', path, handlers); return this; }
  all(path, ...handlers) { this._addRoute('ALL', path, handlers); return this; }

  async handle(request = {}, response = new ExpressResponse(), out) {
    if (Object.getPrototypeOf(response) === ServerResponse.prototype) Object.setPrototypeOf(response, express.response);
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
          },
        };
        response.json(body);
      } else {
        response.status(404).send('Not Found');
      }

      return response;
    };

    const dispatch = async (err) => {
      const layer = layers[idx++];
      if (!layer) return finalize(err);

      if (layer.type === 'middleware') {
        for (const match of layer.mounts) {
          const base = match(request.path);
          if (base) return this._runHandlers([this._mount(layer.handle, base)], request, response, next, err);
        }
        return next(err);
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

    // Middleware can scope next() with AsyncLocalStorage. Keep that scope
    // alive when a downstream handler starts work without returning its promise.
    const next = async (err) => {
      await dispatch(err);
      if (!response.finished && !out) {
        await new Promise(resolve => response.once('finish', resolve));
      }
    };
    await next();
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

  listen(port, ...args) {
    const request = async ({ url, method, headers, body }) => {
      const response = await this.handle({ url, method, headers, body });
      return { status: response.statusCode, headers: response.headers, body: response.body };
    };
    const virtualServer = createVirtualServer(async (req, res) => {
      // The lightweight middleware API exposes a buffered body.
      const body = await buffer(req);
      if (body.length) req.body = body;
      await this.handle(req, res);
    });
    if (virtualServer) return virtualServer.listen(port, ...args);

    const cb = args.at(-1);
    const server = new EventEmitter();
    server.listening = true;
    server.request = request;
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

function express() {
  return new MiniExpress();
}

express.application = {};
express.request = IncomingMessage.prototype;
express.response = ExpressResponse.prototype;
express.static = root => {
  const directory = path.resolve(root);
  const types = { '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.js': 'text/javascript',
    '.mjs': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml', '.properties': 'text/plain', '.svg': 'image/svg+xml' };
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const file = fs.statSync(directory, { throwIfNoEntry: false })?.isFile()
      ? directory : path.resolve(directory, '.' + decodeURIComponent(req.path));
    if (file !== directory && !file.startsWith(directory + '/')) return next();
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
    res.set('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    return res.send(fs.readFileSync(file));
  };
};

express.json = ({ strict = true } = {}) => (req, _res, next) => {
  if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return next();
  const body = req.body;
  if (body == null || typeof body === 'object' && !ArrayBuffer.isView(body) && !(body instanceof ArrayBuffer)) return next();
  const text = typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
  try {
    if (strict && text && !/^\s*[[{]/.test(text)) throw new SyntaxError('Expected JSON object or array');
    req.body = text ? JSON.parse(text) : {};
  } catch (error) {
    return next(Object.assign(error, { status: 400, type: 'entity.parse.failed' }));
  }
  return next();
};

express.text = ({ encoding = 'utf-8' } = {}) => (req, _res, next) => {
  const type = req.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type && type !== 'text/plain') return next();
  const { body } = req;
  req.body = ArrayBuffer.isView(body) || body instanceof ArrayBuffer
    ? Buffer.from(body).toString(encoding) : String(body ?? '');
  return next();
};

express.Router = express;

export default express;
export { express };
export { express as 'module.exports' };
