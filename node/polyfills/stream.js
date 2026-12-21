import { StringDecoder } from './string_decoder.js';
import { EventEmitter } from './events.js';
import { Buffer } from './buffer.js';

export class Readable extends EventEmitter {
  constructor(options = {}) {
    super();
    this._buffer = [];
    if (options.read) this._read = options.read;
    this._readableState = { length: 0, endEmitted: false };
    this._paused = false;
    this._highWaterMark = options.highWaterMark ?? 65536;
    this.readable = true;
    this.destroyed = false;
  }

  static from(iterable, options = {}) {
    const readable = new Readable(options);

    (async () => {
      try {
        for await (const chunk of iterable ?? []) {
          readable.push(chunk);
        }
        readable.push(null);
      } catch (error) {
        readable.errored = error;
        readable.emit('error', error);
        readable.push(null);
      }
    })();

    return readable;
  }

  setEncoding(encoding) {
    this._readableState.decoder = new StringDecoder(encoding);
    return this;
  }

  read() {
    const chunk = this._buffer.shift();
    if (chunk != null) this._readableState.length -= chunk.length ?? 1;
    if (!this._buffer.length) this._read?.();
    return chunk ?? null;
  }

  push(chunk) {
    if (this.destroyed) return false;
    const decoder = this._readableState.decoder;
    if (decoder) {
      if (chunk === null) {
        this._readableState.decoder = undefined;
        const tail = decoder.end();
        if (tail) this.push(tail);
      } else if (typeof chunk !== 'string') {
        chunk = decoder.write(chunk);
        if (!chunk) return true;
      }
    }
    if (chunk === null) {
      this.readable = false;
      this._readableState.endEmitted = true;
      this.emit('end');
      if (!this._writableState) this.emit('close');
      return false;
    }
    if (!this._paused && (this._flowing || this.listenerCount('data'))) this.emit('data', chunk);
    else {
      this._buffer.push(chunk);
      this._readableState.length += chunk.length ?? 1;
      this.emit('readable');
    }
    return !this._paused && this._readableState.length < this._highWaterMark;
  }

  unshift(chunk) {
    this._buffer.unshift(chunk);
    this._readableState.length += chunk.length;
  }

  on(event, listener) {
    super.on(event, listener);
    if (event === 'data' && !this._paused && this._buffer.length) queueMicrotask(() => this.resume());
    return this;
  }

  isPaused() { return this._paused; }
  pause() { this._paused = true; return this; }
  resume() {
    this._paused = false;
    this._flowing = true;
    while (!this._paused && this._buffer.length) this.emit('data', this.read());
    if (!this._paused) this._read?.();
    return this;
  }

  pipe(destination) {
    const resume = () => this.resume();
    const write = chunk => {
      if (typeof destination.write !== 'function') return destination.push?.(chunk);
      if (destination.write(chunk) === false) {
        this.pause();
        destination.once('drain', resume);
      }
    };
    const cleanup = () => {
      this.off('data', write);
      this.off('end', end);
      destination.off?.('drain', resume);
      destination.off?.('close', cleanup);
      this._pipes.delete(cleanup);
    };
    const end = () => {
      cleanup();
      destination.end?.();
    };
    (this._pipes ??= new Map()).set(cleanup, destination);
    this.on('data', write);
    this.on('end', end);
    destination.once?.('close', cleanup);
    return destination;
  }

  unpipe(destination) {
    for (const [cleanup, target] of this._pipes ?? []) {
      if (destination && target !== destination) continue;
      cleanup();
      target.emit?.('unpipe', this);
    }
    return this;
  }

  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.readable = false;
    this.unpipe();
    if (error) {
      this.errored = error;
      this.emit('error', error);
    }
    if (!this._readableState.endEmitted) this.emit('close');
    return this;
  }

  async *[Symbol.asyncIterator]() {
    let wake;
    const notify = () => wake?.();
    this.on('readable', notify);
    this.on('end', notify);
    try {
      while (this.readable || this._buffer.length) {
        if (this._buffer.length) yield this.read();
        else await new Promise(resolve => { wake = resolve; });
      }
      if (this.errored) throw this.errored;
    } finally {
      this.off('readable', notify);
      this.off('end', notify);
    }
  }
}

// Writable and Duplex share one ordered write queue. A stream may complete
// _write synchronously or wait for its peer to accept more data.
const writable = Base => class extends Base {
  constructor(options = {}) {
    super(options);
    if (options.write) this._write = options.write;
    if (options.final) this._final = options.final;
    this.writable = true;
    this._writableState = {
      queue: [], length: 0, highWaterMark: options.highWaterMark ?? 65536,
      corked: 0, writing: false, finished: false, needDrain: false, errorEmitted: false,
    };
  }

  cork() { this._writableState.corked++; }
  uncork() {
    const state = this._writableState;
    if (state.corked) state.corked--;
    this._flushWrites();
  }

  write(chunk, encoding, callback) {
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (!this.writable) throw Error('write after end');
    const state = this._writableState;
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk, encoding);
    state.queue.push({ chunk, callback });
    state.length += chunk.length;
    if (state.length >= state.highWaterMark) state.needDrain = true;
    this._flushWrites();
    return !state.needDrain;
  }

  _flushWrites() {
    const state = this._writableState;
    if (state.writing || state.corked || state.finished || this.destroyed) return;
    if (state.queue.length) {
      state.writing = true;
      const { chunk, callback } = state.current = state.queue.shift();
      this._write(chunk, 'buffer', error => queueMicrotask(() => {
        if (this.destroyed) return;
        state.current = null;
        state.writing = false;
        state.length -= chunk.length;
        callback?.(error);
        if (error) return this.destroy(error);
        if (!state.length && state.needDrain) {
          state.needDrain = false;
          this.emit('drain');
        }
        this._flushWrites();
      }));
    } else if (!this.writable) {
      state.writing = true;
      const finish = error => {
        if (error) return this.destroy(error);
        state.finished = true;
        this.emit('finish');
        if (this.readable === false) this.destroy();
      };
      if (this._final) this._final(finish);
      else finish();
    }
  }

  end(chunk, encoding, callback) {
    if (typeof chunk === 'function') { callback = chunk; chunk = undefined; }
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (callback) this.once('finish', callback);
    if (chunk != null) this.write(chunk, encoding);
    this.writable = false;
    this._writableState.corked = 0;
    this._flushWrites();
    return this;
  }

  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.writable = false;
    const state = this._writableState;
    const done = err => queueMicrotask(() => {
      if (state.current || state.queue.length) {
        const failure = err ?? Object.assign(Error('Stream destroyed'), { code: 'ERR_STREAM_DESTROYED' });
        state.current?.callback?.(failure);
        state.current = null;
        for (const item of state.queue.splice(0)) item.callback?.(failure);
      }
      state.length = 0;
      if (err) {
        this._writableState.errorEmitted = true;
        this.emit('error', err);
      }
      this.emit('close');
    });
    if (this._destroy) this._destroy(error, done);
    else done(error);
    return this;
  }
};

export class Writable extends writable(EventEmitter) {}
export class Duplex extends writable(Readable) {
  constructor(options = {}) {
    super(options);
    this.once('end', () => {
      if (this._writableState.finished) this.destroy();
      else if (options.allowHalfOpen === false && this.writable) queueMicrotask(() => this.end());
    });
  }
}

export class Transform extends Readable {
  constructor(options = {}) {
    super(options);
    this.transform = options.transform;
    this.writable = true;
  }

  async write(chunk, _encoding, callback) {
    if (this.destroyed) return false;
    if (typeof this.transform === 'function') {
      const result = await this.transform.call(this, chunk, (value) => this.push(value));
      if (result !== undefined) this.push(result);
    } else {
      this.push(chunk);
    }
    if (typeof callback === 'function') callback();
    return true;
  }

  async end(chunk) {
    if (chunk !== undefined && chunk !== null) {
      await this.write(chunk);
    }
    this.push(null);
  }
}

export class PassThrough extends Transform {}

export function pipeline(...streams) {
  if (streams.length === 0) throw new Error('Pipeline requires at least one stream');

  const callback = typeof streams[streams.length - 1] === 'function' ? streams.pop() : null;
  const destinations = streams.slice(1);
  const completionTarget = streams[streams.length - 1];

  for (let i = 0; i < streams.length - 1; i += 1) {
    const current = streams[i];
    const next = streams[i + 1];
    if (current && typeof current.pipe === 'function') {
      current.pipe(next);
    }
  }

  const endEvents = ['end', 'finish', 'close'];
  const listeners = new Map();

  const promise = new Promise((resolve, reject) => {
    const cleanup = () => {
      listeners.forEach((listener, target) => {
        endEvents.concat('error').forEach((event) => {
          if (typeof target?.off === 'function') target.off(event, listener[event]);
          else if (typeof target?.removeListener === 'function') target.removeListener(event, listener[event]);
          else if (typeof target?.removeEventListener === 'function') target.removeEventListener(event, listener[event]);
        });
      });
      listeners.clear();
    };

    const onResolve = () => {
      cleanup();
      resolve();
    };

    const onReject = (err) => {
      cleanup();
      reject(err);
    };

    streams.forEach((stream) => {
      const handler = {};
      handler.error = (err) => onReject(err);
      handler.finish = () => stream === completionTarget && onResolve();
      handler.end = () => stream === completionTarget && onResolve();
      handler.close = () => stream === completionTarget && onResolve();

      endEvents.concat('error').forEach((event) => {
        const listener = handler[event];
        if (typeof stream?.on === 'function') stream.on(event, listener);
        else if (typeof stream?.addListener === 'function') stream.addListener(event, listener);
        else if (typeof stream?.addEventListener === 'function') stream.addEventListener(event, listener);
      });

      listeners.set(stream, handler);
    });
  });

  if (callback) {
    promise.then(() => callback()).catch((err) => callback(err));
    return streams[streams.length - 1];
  }

  return promise;
}

export default { Readable, Writable, Duplex, Transform, PassThrough, pipeline };
