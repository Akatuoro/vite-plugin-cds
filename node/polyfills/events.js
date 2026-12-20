// Some Node libraries mix EventEmitter.prototype into existing functions.
const storage = new WeakMap();
function events(target) {
  if (!storage.has(target)) storage.set(target, new Map());
  return storage.get(target);
}

function add(target, name, listener, prepend, once) {
  const map = events(target);
  if (!map.has(name)) map.set(name, []);
  const listeners = map.get(name);
  const entry = { listener, once };
  if (prepend) listeners.unshift(entry);
  else listeners.push(entry);
  return target;
}

export class EventEmitter {
  static EventEmitter = EventEmitter;

  static once(emitter, name) {
    return new Promise((resolve, reject) => {
      const fail = error => {
        emitter.removeListener(name, done);
        reject(error);
      };
      const done = (...args) => {
        emitter.removeListener('error', fail);
        resolve(args);
      };
      emitter.once(name, done);
      if (name !== 'error') emitter.once('error', fail);
    });
  }

  getMaxListeners() { return this._maxListeners ?? 10; }
  setMaxListeners(limit) {
    this._maxListeners = limit;
    return this;
  }

  on(name, listener) { return add(this, name, listener, false, false); }
  addListener(name, listener) { return this.on(name, listener); }
  once(name, listener) { return add(this, name, listener, false, true); }
  prependListener(name, listener) { return add(this, name, listener, true, false); }
  prependOnceListener(name, listener) { return add(this, name, listener, true, true); }
  listeners(name) { return events(this).get(name)?.map(entry => entry.listener) ?? []; }
  listenerCount(name) { return events(this).get(name)?.length ?? 0; }

  removeAllListeners(name) {
    if (arguments.length) events(this).delete(name);
    else events(this).clear();
    return this;
  }

  removeListener(name, listener) {
    const listeners = events(this).get(name);
    const index = listeners?.findLastIndex(entry => entry.listener === listener);
    if (index >= 0) listeners.splice(index, 1);
    return this;
  }

  off(name, listener) { return EventEmitter.prototype.removeListener.call(this, name, listener); }

  emit(name, ...args) {
    const listeners = events(this).get(name);
    if (!listeners?.length) {
      if (name === 'error') throw args[0] ?? new Error('Unhandled error');
      return false;
    }
    for (const entry of [...listeners]) {
      if (entry.once) {
        const index = listeners.indexOf(entry);
        if (index < 0) continue;
        listeners.splice(index, 1);
      }
      entry.listener.apply(this, args);
    }
    return true;
  }
}

export default EventEmitter;
