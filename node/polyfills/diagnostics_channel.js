const channels = new Map();

export function channel(name) {
  if (!channels.has(name)) {
    const listeners = new Set();
    channels.set(name, {
      name,
      get hasSubscribers() { return listeners.size > 0; },
      subscribe(fn) { listeners.add(fn); },
      unsubscribe(fn) { return listeners.delete(fn); },
      publish(message) { for (const fn of listeners) fn(message, name); },
    });
  }
  return channels.get(name);
}

export const hasSubscribers = name => channels.get(name)?.hasSubscribers ?? false;
export const subscribe = (name, fn) => channel(name).subscribe(fn);
export const unsubscribe = (name, fn) => channel(name).unsubscribe(fn);
