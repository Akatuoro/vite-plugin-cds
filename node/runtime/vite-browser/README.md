# Running Vite with browser Rolldown

The [Node adapter](adapter.js) serves both the standalone `vite`
command and imported `createServer()` calls, including middleware mounted
by `cds watch`. The host supplies the Vite version that runs in the
browser. Config and plugins come from the project.

[bindings.js](bindings.js) redirects Vite's imports of Rolldown and its
subpaths when packaging Vite itself. A project alias would take effect
after Vite has already imported its dependencies. The parser and utils
redirects depend on the layout of `@rolldown/browser` 1.5.0.

Each Vite mount owns a dedicated worker. It loads WASM before installing Node
globals, then runs Vite in middleware mode. The root defaults to the command's
working directory. Vite scans the HTML entry and prebundles
dependencies with browser Rolldown. No package names are configured.

## Sandbox and configuration

Online, each server starts on a fresh `vite-<uuid>` subdomain of the editor.
For offline use the playground also prepares one random subdomain per local
session and caches its static launcher there. The editor keeps unused launchers
ready for the first offline Vite run in an imported or duplicated session.
Neither the saved host name nor the preview cache is copied. The worker and filesystem
connection are recreated for every launch. Serve
[the launcher](../public/__vite.html) on the same wildcard host as the
previews with COEP enabled and allow the editor to frame it. The launcher
uses a restrictive content security policy and creates a module worker
from the bundle and WASM assets supplied by the editor. The worker has
its own origin and cannot fetch external resources. Rolldown's WASI
threads share memory within that origin. An opaque data URL worker cannot
share memory with nested workers in Chromium.

[The config loader](config.js) bundles JS or TypeScript config and its
dependencies with browser Rolldown. It supplies the running server's Vite
APIs and a limited set of Node builtins. The config function and plugin
hooks run inside the server worker. The editor receives transformed
assets and proxy routes. It never evaluates config code.

## Filesystem and HMR

[The filesystem adapter](filesystem.js) routes reads under `/workspace` through the
read-only channel to the playground filesystem. This includes dependencies
installed in parent workspaces. Vite and WASI share the same filesystem
object. WASI needs a local descriptor for each open file, so the adapter
opens a temporary copy and unlinks it immediately. Only the descriptor
retains those bytes. The Vite client and the optimizer's `node_modules/.vite`
cache live in worker-local memfs and disappear when the preview stops.

The watcher sends changed paths. Vite reads the current contents and uses
its module graph to determine which modules accept an edit. A WebSocket
adapter scoped to the Vite client connects each page to the server worker
through a dedicated MessagePort. Vite broadcasts updates and plugins can
reply to one client with `client.send()`. The preview control channel stays
open for reloads when a config edit replaces the worker. The watcher ignores
changes under `node_modules`. Restart the preview after replacing installed
dependencies.

## Scope

- Supports external JS, TS and JSX modules, installed dependencies and
  imported CSS. The preview serves optimized JavaScript from Vite's cache.
  It does not expose arbitrary files under `node_modules` or `/@fs/`.
- The installed React plugin provides Fast Refresh. Vite handles HMR,
  including custom events in both directions. The Vite transport is independent of
  application WebSocket listeners.
- Config is bundled as CommonJS. Top-level await, native addons and some
  Node APIs are unavailable. The adapter sets the root, base, cache and
  server transport. It disables env file and PostCSS config discovery.
- Imported `createServer()` exposes `middlewares`, `listen()`, `httpServer`
  and `close()`. Inline options must be structured-cloneable. Put functions
  such as plugin hooks and proxy rewrites in the project's Vite config.
  Vite runs plugin middleware with buffered HTTP requests and responses.
  HTTP proxy rules support prefix and regular expression matches, virtual
  loopback targets and path rewrites.
- Plugins can read files throughout the virtual `/workspace` tree, including
  sibling projects. Only use trusted project code. Sandbox isolation
  protects the editor origin and does not isolate projects from each other.
- Run `npm test -w node-playground -- vite-browser.spec.js` from the repository
  root. The tests exercise Vite transforms, HMR and a WASM build in Chromium.
  Set `PLAYGROUND_BUILD=1` to test the packaged playground.
