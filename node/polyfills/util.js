
/**
 * Converts a callback-based function to a Promise-based one.
 * @param {Function} func - The callback-based function.
 * @returns {Function} - A Promise-based version of the function.
 */
export function promisify(func) {
  return function (...args) {
    return new Promise((resolve, reject) => {
      func(...args, (err, result) => {
        if (err) {
          reject(err);
        } else {
          resolve(result);
        }
      });
    });
  };
}

/**
 * Converts a Promise-based function to a callback-based one.
 * @param {Function} func - The Promise-based function.
 * @returns {Function} - A callback-based version of the function.
 */
export function callbackify(func) {
  return function (...args) {
    const callback = args.pop();
    func(...args)
      .then((result) => callback(null, result))
      .catch((err) => callback(err));
  };
}

export function inspect(value) {
  if (value && typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

inspect.custom = Symbol('inspect.custom');
inspect.defaultOptions = {};

/**
 * Inherits the prototype methods from one constructor into another.
 * @param {Function} ctor - The constructor that will inherit.
 * @param {Function} superCtor - The constructor to inherit from.
 */
export function inherits(ctor, superCtor) {
  if (typeof superCtor !== 'function' && typeof superCtor !== 'object' && superCtor !== null) {
    throw new TypeError('The super constructor must be a function, object, or null', ctor, superCtor);
  }
  ctor.super_ = superCtor;
  if (superCtor) {
    if (typeof superCtor === 'object') Object.setPrototypeOf(ctor.prototype, Object.getPrototypeOf(superCtor))
    else Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
  }
}

export function format(...args) {
  if (typeof args[0] !== 'string' || args.length < 2) return args.map(inspect).join(' ');
  let i = 1;
  const text = args[0].replace(/%[sdj%]/g, match => {
    if (match === '%%') return '%';
    if (i >= args.length) return match;
    const value = args[i++];
    if (match === '%d') return Number(value);
    if (match === '%s') return String(value);
    try {
      return JSON.stringify(value);
    } catch {
      return '[Circular]';
    }
  });
  return [text, ...args.slice(i).map(inspect)].join(' ');
}

export function deprecate(fn, message) {
  let warned = false;
  return function (...args) {
    if (!warned) {
      warned = true;
      console.warn(message);
    }
    return fn.apply(this, args);
  };
}

export const types = { isUint8Array: value => value instanceof Uint8Array };
export const formatWithOptions = (_, ...args) => format(...args);
