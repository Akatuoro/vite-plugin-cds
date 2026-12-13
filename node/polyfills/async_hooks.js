
export const AsyncResource = class {
    constructor(type) {
    }
    runInAsyncScope(fn, thisArg, ...args) {
        return fn.apply(thisArg, args);
    }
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
        return [...this.#active.keys()].at(-1);
    }

    getStore() {
        const scope = this.#scope();
        return scope ? this.#active.get(scope) : this.#entered;
    }

    async run(store, callback, ...args) {
        const name = `__asyncStore${i++}`

        // Place a marker for the stack trace
        const fn = (new Function(`return async function ${name}(cb, ...args) { return await cb(...args) }`))()
        this.#active.set(name, store);
        try {
            return await fn(callback, ...args)
        }
        finally {
            this.#active.delete(name);
        }
    }
    enterWith(store) {
        const scope = this.#scope();
        if (scope) this.#active.set(scope, store);
        else this.#entered = store;
    }
}
