# Browser Node runtime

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

Mounts cannot overlap or replace the root directory. The runtime reserves the trees under `/home`, `/usr`, `/tmp`, `/bin` and `/opt`. Use paths without empty, `.` or `..` segments.

### Package and filesystem limits

For packages that declare bundled dependencies, the runtime mounts JavaScript and JSON files from the installed distribution under `/opt/node_modules`. This preserves dynamic module loading and package subpaths. Other packages must bundle to standalone CommonJS with supported built-ins. Native addons and separate data files are unsupported. Browser preview entries still use project dependencies.

Each Node process mounts the runner's `/home` and `/usr` trees, including project files and local and global npm installs. Running servers see changes made by the shell and other processes. The rest of the filesystem is private to the process, including `/tmp`. Built-in commands under `/bin` and configured packages under `/opt` are read-only local mounts. Each process keeps its own working directory, file descriptors and module cache.

`fs.mount('/home', volume)` routes absolute paths under `/home` to the same paths on the volume. Calling `fs.mount(path)` without a volume makes the file or directory at that path read-only. Mounts cannot overlap. Copies can cross mounts. Renames across mounts fail with `EXDEV`.

Use Chrome, Chromium or Safari with the isolation headers supplied by the Vite config. Project code runs in an opaque data URL worker. Chrome launches it from a trusted same-origin frame so it can share memory with the runtime. Safari uses an opaque frame and data URLs for SQLite and ES modules. The sandbox requires shared memory over a MessagePort. Firefox currently rejects this transfer.

The `commandTimeout` option sets the foreground process deadline in milliseconds. It defaults to 15,000. The playground allows 120,000 so a command can wait for network retries. Referenced one-shot timers keep a command in the foreground. Servers, intervals and watchers can run in the background.

Each runner serializes commands and retains its own in-memory filesystem and working directory. Source paths are relative to `/home`. Results include `text`, `failed`, `cwd`, global `bins` and a `files` snapshot. Files that cannot be decoded as UTF-8 retain their bytes. Pass `print` for background output and `onFiles` for snapshots after background writes.

Call `run.interrupt()` to interrupt the current command. This closes its Node sandbox or aborts pending npm downloads. Synchronous work in the runtime worker can finish before it processes the interrupt. Completed filesystem writes remain in place. Use `kill <pid>` for a listening server.

To switch projects while the terminal is idle, call `run.stopAll()` to stop background jobs. Use `await run('')` to collect their final writes, then `await run.replace(sources)` to replace the project and return to `/home`. Supply all project files with relative paths. Empty folders use a trailing slash and a `null` value. Installed packages are reused where the manifest and lockfiles match.

Call `run.dispose()` when you no longer need the runtime. It stops all processes, closes previews and discards the in-memory filesystem. Active, queued and future calls to `run()` and `run.sync()` reject. Repeated disposal is safe.

Preview startup has a separate 10-second deadline. If it times out, the server stays available on the virtual network and the command queue can continue.

The optional third argument to `run` applies a file operation after writing sources and before running the command. Use `{ to }` to create an empty file, `{ from, to }` to rename it or `{ from }` to delete it. Existing destinations are rejected. The [playground](../test/node/README.md) handles browser storage and optional HTTP previews.
