# Browser Node runtime

## Sandbox SDK

Use the framework-independent [sandbox API](./sandbox.d.ts) in a browser app built with Vite. Install the optional peers `@rolldown/browser`, `@sqlite.org/sqlite-wasm`, `npm`, `buffer` and `isomorphic-git` at the versions in [package.json](../package.json). Export the sandbox configuration from `vite.config.js`.

```js
export { sandboxConfig as default } from 'vite-plugin-cds/node/runtime/vite.js'
```

In the browser, create one sandbox per independent project. The following example runs without external network access.

```js
import { createSandbox } from 'vite-plugin-cds/node/sandbox.js'

const box = await createSandbox()
try {
  await box.mount({
    'message.txt': 'Hello',
    'index.js': `
      const fs = require('node:fs')
      require('node:http').createServer((req, res) => {
        res.end(fs.readFileSync('message.txt'))
      }).listen(3000)
    `,
  })
  const baseline = await box.checkpoint('Working')
  const server = await box.start('node index.js')
  console.log(await (await server.fetch('/')).text()) // Hello
  await box.writeFile('message.txt', 'Changed')
  console.log(await (await server.fetch('/')).text()) // Changed
  await box.restore(baseline) // Stops the server and restores files and cwd
  console.log(await box.readFile('message.txt')) // Hello
} finally {
  box.dispose()
}
```

- `mount(files)` merges files into the working tree. Paths are relative to `/workspace`. Supply text, `Uint8Array` values or `null` for empty directories with a trailing slash. Use `files()`, `readFile(path)`, `writeFile(path, value)` and `remove(path)` to manage the project. Directory removal is recursive and requires the trailing slash.
- `exec(command)` accepts a shell string or an argument array. Inspect `{ text, failed, exitCode, cwd, pid, ports }` on the result. Check `failed` before proceeding. The SDK allows 120 seconds per foreground process by default. Pass `print` to receive background output and `onFiles` for background writes.
- Use `await box.exec(['node', '-e', 'console.log(process.argv[1])', value])` for a short CommonJS script. The argument array passes values literally without shell expansion.
- `start(command, { port })` returns the selected HTTP server or throws if it did not start. Omit the port to use the first HTTP listener. `server.fetch(path, init)` and `box.fetch('http://localhost:3000/path', init)` return standard responses over the virtual network. Redirects require explicit handling. A stale server handle cannot address a new job on the same port.
- `ports()` lists HTTP ports. `interrupt()` cancels the current command. `await server.stop()` or `await box.stop(pid)` stops one job. `await box.stop()` stops all jobs. Dispose the sandbox when finished.
- `checkpoint(name?)` returns a Git commit ID. `checkpoints()` lists metadata including parent IDs. `restore(id)` discards uncheckpointed changes, so checkpoint first if you need them. New checkpoints branch from the selected commit. The SDK saves only the project and its working directory. Files under `$HOME` and global npm tools survive a checkout within the same runtime and disappear on disposal. `await box.fork(id?)` creates an independent sandbox from that commit or the current files. Forks start with fresh history and no running processes or installed packages.
- Set `storageKey` to persist checkpoints in IndexedDB and resume from `box.head`. A saved head takes precedence over initial files. Without a key, history lasts until disposal. Use different keys for independent workspaces.
- Set `inspectDatabases: true` to access live SQLite connections through `box.databases()`. Each exposes `query(sql, parameters?)` and `export()`. SQL can modify the running application. `onNetwork` receives updates keyed by request ID for host and preview HTTP calls. Keep captured data private.
- Use `server.fetch()` without any preview hosts. To expose a browser preview as well, serve the playground's [preview assets and wildcard hosts](../test/node/README.md#static-deployment), load `/preview-host.js` in the host HTML and pass `preview: { origins: element }`. Each running port adds a link to this container. The preview service worker needs a dedicated origin.

The host page must be cross-origin isolated. The Vite configuration supplies development headers. For a deployed build, configure the [isolation headers and preview hosts](../test/node/README.md#static-deployment). To bundle additional packages with the SDK, use `createRuntimeConfig({ packages, checkpoints: true })`. Enable [external fetch](#external-fetch) explicitly for online npm installs. Only execute code and commands supplied by other people after review.

## Low-level runtime

For static built-in aliases use `nodeVite()` from `node/vite.js`. For an interactive runtime, install the optional peers `@rolldown/browser`, `@sqlite.org/sqlite-wasm` and `npm` at the versions listed in package.json. Export `runtimeConfig` from `vite-plugin-cds/node/runtime/vite.js` as your Vite config. It supplies the worker plugins, isolation headers and preview public directory.

```js
import { createRuntime } from 'vite-plugin-cds/node/runtime/index.js'

const run = createRuntime({ fetchOrigins: [{ origin: 'https://registry.npmjs.org', headers: ['accept', 'content-type', 'content-encoding'] }] })
const result = await run('node index.js', { 'index.js': 'console.log(process.version)' })
console.log(result.text)
```

The default config warms npm (including npx) in the background. To choose packages, install them in your Vite project and export a custom config.

```js
import { createRuntimeConfig } from 'vite-plugin-cds/node/runtime/vite.js'

export default createRuntimeConfig({ packages: ['npm', 'ms', 'semver'] })
```

The list replaces the default. Use `[]` to omit all packages. Additional packages provide their root module and JavaScript bins to Node sandboxes. Project dependencies take precedence.

All bundled commands run in the same opaque Node sandbox as project scripts. They are mounted read-only under `/opt/bin`, after `/usr/local/bin` and `/bin` on the default `PATH`. Existing package objects with a `name` still work. The old `trusted` flag has no effect.

Express resolves from installed dependencies. Run `npm install express` in projects that use it directly.

### External fetch

`createRuntime({ fetchOrigins })` accepts an array of exact HTTP or HTTPS origins. The default `[]` blocks external requests. Include the npm registry to enable online installs. For example, a project that also calls an API can use this configuration.

```js
const run = createRuntime({
  fetchOrigins: [
    { origin: 'https://registry.npmjs.org', headers: ['accept', 'content-type', 'content-encoding'] },
    'https://api.example.org:8443',
  ],
})
```

A string allows all request headers permitted by the bridge and browser. An object with `origin` and `headers` limits the headers forwarded for that origin. The example drops extra client headers that can trigger a CORS preflight on public registry reads.

Every script and child process in that runtime can use `fetch()`, `node:http` and `node:https` to send requests, including writes, to **any path** on those origins. Scheme and port matter. Wildcards, paths and embedded credentials are invalid. HTTP loopback requests stay on the virtual network. The allowlist does not change virtual sockets or browser previews.

The host checks the origin, omits cookies and authorization headers, and rejects redirects. Direct requests are subject to browser CORS. Request bodies are buffered and response bodies stream back to the sandbox. Stopping a process aborts its pending requests. External Node HTTP requests use this bridge. The browser manages TLS and connection pooling. Custom agents, proxy connections and raw TLS sockets are unsupported.

npm and npx run their original CLI files in the sandbox. npm's own HTTP client, cache, integrity checks and archive extraction handle installs. Node reports `/usr/local/bin/node` as its executable, so npm derives `/usr/local` as its global prefix. Global binaries are installed alongside the read-only interpreter. The cache in `/home/.npm` is shared across processes for the lifetime of the runtime.

The playground uses npm's default settings. Install scripts run in the sandbox and can modify the project. npm can check for updates and send dependency names and versions to the registry for auditing. The playground proxies registry POSTs because the registry rejects the browser's CORS preflight for compressed audit reports.

### Optional same-origin proxy

For an upstream that does not support CORS, map each method that needs a proxy to a same-origin path prefix. Share the configuration between `createRuntime({ fetchOrigins })` and the Vite config. For example, the following configuration forwards a POST to `https://files.example.org/items?version=1` through `/__fetch/files/items?version=1`. GET requests go directly to the upstream.

```js
// fetch-origins.js
export const fetchOrigins = [{
  origin: 'https://files.example.org',
  headers: ['accept', 'content-type', 'content-encoding'],
  proxy: { POST: '/__fetch/files' },
}]
```

```js
// vite.config.js
import { mergeConfig } from 'vite'
import { runtimeConfig, fetchProxy } from 'vite-plugin-cds/node/runtime/vite.js'
import { fetchOrigins } from './fetch-origins.js'

export default mergeConfig(runtimeConfig, { plugins: [fetchProxy(fetchOrigins)] })
```

The Vite plugin serves the routes during development and preview. It requires same-origin Fetch Metadata, fixes each prefix to one upstream, and forwards only permitted `Accept`, `Content-Type` and `Content-Encoding` headers. The bridge chooses the route before sending the request and never retries a failed write through another route. The sandbox sees the original URL.

For production, configure the same routes on the editor's server. See the [nginx example](../test/node/default.conf.template). A static file host alone cannot proxy requests. Each route exposes the configured method across the upstream's paths. Use only intended public upstreams and apply access controls or rate limits appropriate for the deployment.

### Read-only file mounts

Use `createRuntime({ mounts })` to make configuration files and other assets available to the shell and all Node processes, including subprocesses. No custom files are mounted by default.

```js
const run = createRuntime({
  mounts: {
    '/etc': { 'example/settings.json': '{"debug":false}' },
    '/var/assets': { 'sample.bin': Uint8Array.of(0, 255) },
  },
})
```

Each key is an absolute directory. Its entries map relative file paths to strings or `Uint8Array` values. The runtime snapshots the files at startup and keeps them outside the editable project. Any sandbox script can read them, so keep secrets out of mounts.

Mounts cannot overlap or replace the root directory. The runtime reserves the trees under `/workspace`, `/home`, `/usr`, `/tmp`, `/bin` and `/opt`. Use paths without empty, `.` or `..` segments.

### Package and filesystem limits

For packages that declare bundled dependencies, the runtime mounts JavaScript and JSON files from the installed distribution under `/opt/node_modules`. This preserves dynamic module loading and package subpaths. Other packages must bundle to standalone CommonJS with supported built-ins. Native addons and separate data files are unsupported. Browser preview entries still use project dependencies.

Each Node process mounts the project at `/workspace`, the virtual home directory at `/home` and global npm tools under `/usr/local`. The shell starts in `/workspace`. `cd` and `cd ~` go to `$HOME`. Running servers see changes made by the shell and other processes. The rest of the filesystem is private to the process, including `/tmp`. Built-in commands under `/bin` and configured packages under `/opt` are read-only local mounts. Each process keeps its own working directory, file descriptors and module cache.

`fs.mount('/home', volume)` routes absolute paths under `/home` to the same paths on the volume. Calling `fs.mount(path)` without a volume makes the file or directory at that path read-only. Mounts cannot overlap. Copies can cross mounts. Renames across mounts fail with `EXDEV`.

Use Chrome, Chromium or Safari with the isolation headers supplied by the Vite config. Project code runs in an opaque data URL worker. Chrome launches it from a trusted same-origin frame so it can share memory with the runtime. Safari uses an opaque frame and data URLs for SQLite and ES modules. The sandbox requires shared memory over a MessagePort. Firefox currently rejects this transfer.

The `commandTimeout` option sets the foreground process deadline in milliseconds. It defaults to 15,000. The playground allows 120,000 so a command can wait for network retries. Referenced one-shot timers keep a command in the foreground. Servers, intervals and watchers can run in the background.

Each runner serializes commands and retains its own in-memory filesystem and working directory. Source paths are relative to `/workspace`. Results include `text`, `failed`, `cwd`, global `bins` and a `files` snapshot. Files that cannot be decoded as UTF-8 retain their bytes. Pass `print` for background output and `onFiles` for snapshots after background writes.

The [playground](../test/node/README.md#sessions) also stores the virtual home per session. A host that needs this behavior can pass `onHome(changes, background)` to `createRuntime` and call `await run.openHome(entries)` once before the first command. Start with an empty map for a new session. Apply each `[relativePath, entry]` pair to that session’s map, deleting the path when the entry is `undefined`. Keep this map separate from project snapshots and exports. The host owns persistence. Without `openHome`, the runtime keeps home files in memory only.

Call `run.interrupt()` to interrupt the current command. This closes its Node sandbox or aborts pending npm downloads. Synchronous work in the runtime worker can finish before it processes the interrupt. Completed filesystem writes remain in place. Use `kill <pid>` for a listening server.

To switch projects while the terminal is idle, call `run.stopAll()` to stop background jobs. Use `await run('')` to collect their final writes, then `await run.replace(sources, cwd)` to replace the project. The working directory defaults to `/workspace` if omitted or missing. A checkout leaves home files and global npm tools in place for the lifetime of the runtime. Supply all project files with relative paths. Empty folders use a trailing slash and a `null` value. The runtime keeps three inactive installations in memory and reuses them when their paths and package inputs match.

Call `run.dispose()` when you no longer need the runtime. It stops all processes, closes previews and discards the in-memory filesystem. Active, queued and future calls to `run()` and `run.sync()` reject. Repeated disposal is safe.

Preview startup has a separate 10-second deadline. If it times out, the server stays available on the virtual network and the command queue can continue.

The optional third argument to `run` applies a file operation after writing sources and before running the command. Use `{ to }` to create an empty file, `{ from, to }` to rename it or `{ from }` to delete it. Existing destinations are rejected. The [playground](../test/node/README.md) handles browser storage and optional HTTP previews.
