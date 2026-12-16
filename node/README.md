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

Each Node process mounts the runner's `/home` and `/usr` trees, including project files and local and global npm installs. Running servers see changes made by the shell and other processes. The rest of the filesystem is private to the process, including `/tmp`. Built-in commands under `/bin` and configured packages under `/opt` are read-only local mounts. Each process keeps its own working directory, file descriptors and module cache.

`fs.mount('/home', volume)` routes absolute paths under `/home` to the same paths on the volume. Calling `fs.mount('/opt')` without a volume makes the existing subtree read-only. Mounts cannot overlap. Copies can cross mounts. Renames across mounts fail with `EXDEV`.

Use Chrome, Chromium or Safari with the isolation headers supplied by the Vite config. Project code runs in an opaque data URL worker. Chrome launches it from a trusted same-origin frame so it can share memory with the runtime. Safari uses an opaque frame and data URLs for SQLite and ES modules. The sandbox requires shared memory over a MessagePort. Firefox currently rejects this transfer.

Each runner serializes commands and retains its own in-memory filesystem and working directory. Source paths are relative to `/home`. Results include `text`, `failed`, `cwd`, global `bins` and a `files` snapshot. Files that cannot be decoded as UTF-8 retain their bytes. Pass `print` for background output and `onFiles` for snapshots after background writes.

Call `run.interrupt()` to interrupt the current command. This closes its Node sandbox or aborts pending npm downloads. Synchronous work in the runtime worker can finish before it processes the interrupt. Completed filesystem writes remain in place. Use `kill <pid>` for a listening server.

The optional third argument to `run` applies a file operation after writing sources and before running the command. Use `{ to }` to create an empty file, `{ from, to }` to rename it or `{ from }` to delete it. Existing destinations are rejected. The [playground](../test/node/README.md) handles browser storage and optional HTTP previews.
