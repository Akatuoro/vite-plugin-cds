export class EventEmitter {
  static EventEmitter = EventEmitter;
  #events = new Map();
  #maxListeners = 10;

  getMaxListeners() { return this.#maxListeners; }
  setMaxListeners(limit) {
    this.#maxListeners = limit;
    return this;
  }

  #add(name, listener, prepend, once) {
    if (!this.#events.has(name)) this.#events.set(name, []);
    const listeners = this.#events.get(name);
    const entry = { listener, once };
    if (prepend) listeners.unshift(entry);
    else listeners.push(entry);
    return this;
  }

  on(name, listener) { return this.#add(name, listener, false, false); }
  addListener(name, listener) { return this.on(name, listener); }
  once(name, listener) { return this.#add(name, listener, false, true); }
  prependListener(name, listener) { return this.#add(name, listener, true, false); }
  listeners(name) { return this.#events.get(name)?.map(entry => entry.listener) ?? []; }
  listenerCount(name) { return this.#events.get(name)?.length ?? 0; }

  removeListener(name, listener) {
    const listeners = this.#events.get(name);
    const index = listeners?.findLastIndex(entry => entry.listener === listener);
    if (index >= 0) listeners.splice(index, 1);
    return this;
  }

  off(name, listener) { return this.removeListener(name, listener); }

  emit(name, ...args) {
    const listeners = this.#events.get(name);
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
