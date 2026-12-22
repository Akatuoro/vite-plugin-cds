
export const AsyncResource = class {
    constructor(type) {
    }
    runInAsyncScope(fn, thisArg, ...args) {
        return fn.apply(thisArg, args);
    }
}

// HTTP middleware often calls next() synchronously, then continues on a
// later socket event. Keep its context on the request, not the socket or
// the server, and re-enter it when delivering the request body.
let current;
let task;

// Timers are separate browser tasks. Restore the scheduling request for the
// callback and its promise continuations, including timers outside HTTP.
export function bindTask(callback) {
    const origin = task;
    return (...args) => {
        task = origin;
        return callback(...args);
    };
}

export function createRequestScope(response) {
    const stores = new Map();
    const release = () => {
        response.off('finish', release);
        response.off('close', release);
        if (task === stores) task = undefined;
        stores.clear();
    };
    response.once('finish', release);
    response.once('close', release);
    return callback => {
        const previous = current;
        current = task = stores;
        try {
            return callback();
        } finally {
            current = previous;
        }
    };
}

let i = 0;
export const AsyncLocalStorage = class {
    #active = new Map();
    #entered;

    #scope() {
        // V8 allows tracing of async function calls.
        // All involved functions must be recognizable as such (-> async).
        // Promise forwarding without async (`function (cb) {return cb().then() }`) can break it.
        // https://v8.dev/docs/stack-trace-api
        const original = Error.stackTraceLimit;
        Error.stackTraceLimit = Infinity;
        try {
            for (const [name] of new Error().stack?.matchAll(/__asyncStore\d+/g) ?? []) {
                if (this.#active.has(name)) return name;
            }
        } finally {
            Error.stackTraceLimit = original;
        }
        // Some promise chains lose V8's async frames. An outer callback can
        // finish before its child, so only consider scopes still running.
        return [...this.#active].findLast(([, entry]) => entry.task === task)?.[0];
    }

    getStore() {
        const scope = this.#scope();
        if (scope) return this.#active.get(scope).store;
        return task?.has(this) ? task.get(this) : this.#entered;
    }

    async run(store, callback, ...args) {
        const name = `__asyncStore${i++}`
        if (current && !current.has(this)) current.set(this, store);

        // Place a marker for the stack trace
        const fn = (new Function(`return async function ${name}(cb, ...args) { return await cb(...args) }`))()
        this.#active.set(name, { store, task });
        try {
            return await fn(callback, ...args)
        }
        finally {
            this.#active.delete(name);
        }
    }
    enterWith(store) {
        const scope = this.#active.get(this.#scope());
        if (task && (!scope || scope.store === task.get(this))) task.set(this, store);
        else if (!scope) this.#entered = store;
        if (scope) scope.store = store;
    }
}
