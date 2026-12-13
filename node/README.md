# Browser Node runtime

For static built-in aliases use `nodeVite()` from `node/vite.js`. For an interactive runtime, install the optional peers `@rolldown/browser`, `@sqlite.org/sqlite-wasm`, `modern-tar` and `npm` at the versions listed in package.json. Export `runtimeConfig` from `vite-plugin-cds/node/runtime/vite.js` as your Vite config. It supplies the worker plugins, isolation headers and preview public directory.

```js
import { createRuntime } from 'vite-plugin-cds/node/runtime/index.js'

const run = createRuntime()
const result = await run('node index.js', { 'index.js': 'console.log(process.version)' })
console.log(result.text)
```

Each runner serializes commands and retains its own in-memory filesystem and working directory. Source paths are relative to /home. Results include text, failed, cwd and a text snapshot of visible files. Pass a print callback for background output. See the [playground](../test/node/README.md) for optional HTTP previews and deployment requirements.
