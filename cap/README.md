# Vite Plugin for CAP in the Browser

## Mechanisms

The CAP Node.js runtime `@sap/cds` is written in JS. There are however a few hurdles to overcome when running in the Browser:
- No Node.js dependencies available -> use [node](../node/) plugin or another Node.js compatibility layer
- Express is not available in the browser -> mocked as part of the node plugin
- better-sqlite3 is not available in the browser -> use sqlite3-wasm with a compatibility layer to better-sqlite3
  - potentially: compile better-sqlite3 to wasm
- Cut off unnecessary libs by injecting a noop
- The compiler passes its CommonJS module to its own lazy loader. The [dynamic require plugin](../README.md#dynamic-commonjs-modules) supplies a caller-specific `module.require` and registers the compiler’s `@sap/cds-compiler/lib/**/*.js` files in a separate registry. This keeps the compiler chunk independent of CAP.
- The plugin generates a module registry from the development CAP environment and [additional Vite configuration](../README.md#dynamic-cap-modules). Literal `require()` calls inside loader functions let Rolldown bundle dependencies without evaluating them during CAP startup.
- Browser shims export `'module.exports'` when CommonJS callers need a particular function or object.
- The runtime uses reflection, so the plugin enables Rolldown's `keepNames` option.
- The test harness is replaced with a no-op in browser builds.

## Limitations

### Asynchronous context tracking

Node.js supports context tracking via its [AsyncLocalStorage API](https://nodejs.org/api/async_context.html) to keep a context across asynchronous callbacks and promises.
In CAP, each request / transaction typically has its own context.

Browsers do not have this functionality, so it is not possible (or very hard -> [zone.js](https://www.npmjs.com/package/zone.js)) to polyfill.

As a result, the current implementation assumes that only one request and transaction exists at a time. Code affected: everything that uses `ctx.context` instead of `req.context`.

The V8 engine has async stack traces, so a [best-effort implementation](../node/polyfills/async_hooks.js) is polyfilled. It sets a marker when a context is being set and searches the stack trace for the newest marker when the context is retrieved.
While it works for some use cases, it can easily be disrupted if a function in between is not async and only implicitely forwards promises.
