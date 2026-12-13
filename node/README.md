# Browser Node runtime

For static built-in aliases use `nodeVite()` from `node/vite.js`. For an interactive runtime, install the optional peers `@rolldown/browser`, `@sqlite.org/sqlite-wasm`, `modern-tar` and `npm` at the versions listed in package.json. Export `runtimeConfig` from `vite-plugin-cds/node/runtime/vite.js` as your Vite config. It supplies the worker plugins, isolation headers and preview public directory.

```js
import { createRuntime } from 'vite-plugin-cds/node/runtime/index.js'

const run = createRuntime()
const result = await run('node index.js', { 'index.js': 'console.log(process.version)' })
console.log(result.text)
```

The default config warms npm (including npx) in the background. To choose packages, install them in your Vite project and export a custom config.

```js
import { createRuntimeConfig } from 'vite-plugin-cds/node/runtime/vite.js'

export default createRuntimeConfig({ packages: ['npm', 'ms', { name: 'semver', trusted: true }] })
```

The list replaces the default. Use `[]` to omit all packages. Additional packages provide their root module and JavaScript bins to Node sandboxes. Project dependencies take precedence.

Only opt in with `trusted: true` for audited CLIs that never evaluate project code. Their bins run in the runtime worker with direct filesystem and browser API access. Each invocation gets a fresh process and module cache. npm and npx use this mode by default with a registry adapter. Project scripts and installed binaries still run in the sandbox.

Packages must bundle to standalone CommonJS with supported built-ins. Native addons, separate data files and package subpaths are outside this option. Browser preview entries still use project dependencies.

Each runner serializes commands and retains its own in-memory filesystem and working directory. Source paths are relative to /home. Results include text, failed, cwd and a text snapshot of visible files. Pass a print callback for background output. See the [playground](../test/node/README.md) for optional HTTP previews and deployment requirements.
