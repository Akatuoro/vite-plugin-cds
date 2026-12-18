# Node playground

Run `npm start -w node-playground` from the repository root and open the localhost URL printed by Vite. It redirects to the editor at `playground.localhost` on the same port.

## Docker

Build and serve the production playground from the repository root.

```sh
docker build -t node-playground .
docker run --rm -p 127.0.0.1:8080:3001 node-playground
```

Open [http://localhost:8080](http://localhost:8080). The container listens on `PORT` (default `3001`) and sets the isolation headers. Point the reverse proxy at this port for both the editor and its wildcard preview hosts. See [Static deployment](#static-deployment).

## Working in the playground

The playground opens in the terminal. New projects include `index.js`, `src/server.js` and `package.json` in `/home`. Edits autosave in this browser and reach the virtual filesystem before the next command.

- Run `code .` or `code src` to open a folder above the terminal. The explorer button collapses the file tree. Use the editor’s **•••** menu for file actions and bundling.
- Choose **••• → Reset playground…** to restore the starter files and return to the terminal. On desktop, run `code .` first to show the menu. Reset replaces the files shared by tabs in this browser and stops processes in the current tab. Other tabs keep their in-memory copies until reloaded.
- Run `npm start` in a new project to preview the sample server. Close the preview and click the port in the terminal header to reopen it without restarting the server.
- Swipe left on a file or folder to reveal **Rename** and **Delete**. Swipe right or tap the row to dismiss. Drag the terminal header to resize it. Click **−** to minimize it. Click **Terminal** to maximize or restore it, or use the up arrow on the minimized bar.
- Install the app from a supporting browser for a standalone window. Where available, enable the window controls overlay to put the playground header in the title bar.
- Use **+** for a file or right-click a folder or blank space to create a file or folder. Press Enter to save an inline name, or Escape to cancel. Nested names such as `lib/math.js` create missing folders.
- Right-click an item to rename, delete, copy its virtual path or open its directory in the terminal. Drag files or folders within the explorer to move them. Drop local files to import copies. Existing names are protected.
- **Collapse all folders** folds the tree without closing the active file. Click a folder to expand it again.
- The editor loads Shiki grammars on demand. Highlighting covers JavaScript, JSX, TypeScript, TSX, JSON, HTML, XML, CSS, SQL, YAML and Markdown. CDS files, unknown formats and files over 150,000 characters use plain text.
- Use the arrow keys to navigate, F2 or Enter on macOS to rename, Ctrl/⌘ + B to toggle the explorer, and Ctrl/⌘ + P to find files. Drag the explorer edge to resize it. Folder expansion and width are remembered in this browser.
- Empty project folders persist across reloads. The explorer expands dependency folders on demand and keeps their contents read-only.
- **Stop** or Ctrl+C interrupts a running command. When idle, **Stop server** stops the displayed server or the most recent one if no server is selected. Ctrl+C preserves the normal copy shortcut for selected text and clears a pending terminal draft first.

- **Run Node** executes the selected script in a sandbox and prints output in the terminal. Use Ctrl/⌘ + Enter.
- **Bundle & preview** bundles the selected file with Rolldown and opens it in a browser frame. Use Ctrl/⌘ + Shift + Enter. JSX defaults to bundling with either shortcut.
- **Run example** adds the selected example to the current project. D3 and React install dependencies in `/home` and use separate entry files. Existing entries are reused so you can edit and rerun them. After installation, use Bundle & preview to rebuild offline.
- **CAP bookshop** installs the global CDS toolkit, creates `/home/bookshop`, then runs `cds init --add nodejs,sample && cds serve` inside it. Subsequent runs reuse the generated project. Edit the service and run `cds serve` to restart it.

To add a React catalog, run these commands in the playground terminal from `/home/bookshop` with CAP running on port 4004.

```sh
cds add react --into catalog
npm install
npm run dev -w catalog
```

The playground recognizes the generated Vite template and uses Rolldown to serve the React app on virtual port 5173. It forwards `/odata` to CAP. Rerun `npm run dev -w catalog` after edits. This preview skips Vite plugins, hot reload and deployment builds.

Use `help` for terminal commands and the arrow keys for history. The worker loads npm and npx in the background. Run `npm --version` before going offline to confirm the CLI is ready.

### On phones

At 760 CSS pixels wide or less, tap the filename to open code or the port in the terminal bar to return to the live preview. The explorer slides over the workspace and closes when you pick a file. Swipe left on a file or folder to reveal **Rename** and **Delete**. Swipe right or tap the row to dismiss. Drag the terminal header up or down to switch between the minimized bar, partial drawer and full terminal. The terminal label and the minimize and restore buttons work without dragging.

The play button runs the root project's `npm start` script when defined, changing the terminal directory to `/home` if needed. Otherwise it runs the selected JavaScript file or bundles JSX. Use **•••** for file actions, examples and the full terminal.

### After a reload

The explorer restores regular project files from IndexedDB for the same browser profile and editor origin, including the port. The last selected file is remembered per tab. Tabs have separate running processes and share saved files. Reload to pick up another tab's changes. If two tabs edit the same file, the last save wins.

Installed packages, global tools, symlinks, file permissions and the `.git`, `.npm` and `.cache` folders are temporary. Run `npm install` to restore dependencies from the saved manifest and lockfile, or rerun an example. The CAP example reinstalls the CLI and keeps your edited bookshop. Clearing site data removes the saved project.

## HTTP previews

When a process listens on a virtual port, the Preview panel lists its origin. Click a link to open the server in a new tab. Use `ports` in the playground terminal to list processes, `preview 4004` to switch the embedded preview, or `kill <pid>` to stop a process. Keep the playground tab open.

The first listener on port 4004 gets `http://4004.playground.localhost:5173` when Vite runs on 5173. A Web Lock reserves that name across tabs of the editor in the same browser profile. A second tab gets `http://4004-<id>.playground.localhost:5173` and keeps it until the listener stops.

Links work in the browser running the process. There is no TCP listener for curl or another device. Old links to a reused name reach the new listener. Browser storage for that origin can persist across restarts. Use test credentials only.

## Browser architecture

- The virtual Node process runs in an opaque sandbox worker. The editor owns the port registry.
- A hidden document on each preview origin registers a service worker and connects to the editor via a MessageChannel. The worker can rediscover this document after suspension. Requests and responses travel within the browser. External scripts and other network resources load normally under browser policies.
- The editor's own service worker lets editor code read virtual APIs. Previously initialized origins can reload from the cached bootstrap while offline. A new hostname needs access to the static files first.
- The editor and its previews use distinct origins on the same site. Chrome opens the application URL directly. Safari partitions service workers by top-level origin, so a standalone preview redirects to a full-window frame at `/__preview-tab.html` on the editor host. The address bar keeps the requested URL in the fragment. Navigation inside the frame does not update that fragment.
- HTTP Basic challenges from a preview open a sign-in dialog in the playground tab. The bridge retries the original request once and shares credentials across tabs for that listener. Sign out clears credentials for all listeners. Requests with explicit authorization or omitted credentials bypass the dialog.
- The preview owns the root service worker scope and reserves `/__preview.html`. HTTP bodies are buffered. Application WebSocket upgrades and streaming responses are unsupported.

## Static deployment

Serve the same build at the root of the editor host and its wildcard subdomains. For example, use `play.example.com` and `*.play.example.com` with wildcard DNS and TLS. A listener on port 4004 will appear at `https://4004.play.example.com`. No application backend or WebSocket relay is required.

Serve the service worker and JavaScript files with their correct MIME types. Keep the editor cross-origin isolated for Rolldown and allow the editor to embed the preview bootstrap. The static build was tested with these headers.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: cross-origin
```

If you set a `frame-ancestors` policy on the bootstrap, allow the exact editor origin. GitHub Pages alone does not provide the required wildcard routing and header configuration.

## Tests

Run `npm test -w node-playground` for the browser suite. Set `PLAYGROUND_LIVE_UI5=1` to also wait for the UI5 app to load from the public CDN and display records from the sample database.

Set `PLAYGROUND_CHANNEL=chrome` to test installed Chrome. Set `PLAYGROUND_BUILD=1` to test the production build. Registry fixtures default to live fallback on cache misses. Use `PLAYGROUND_REGISTRY=record` to refresh them and `PLAYGROUND_REGISTRY=replay` to require them.

Run `npm test -w node-playground -- -c partition.config.js` to exercise Chromium's default third-party storage partitioning. Playwright normally disables it.
