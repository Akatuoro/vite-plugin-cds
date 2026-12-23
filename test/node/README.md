# Node playground

Run `npm start -w node-playground` from the repository root and open the localhost URL printed by Vite. It redirects to the editor at `playground.localhost` on the same port.

## Docker

Build and serve the production playground from the repository root.

```sh
docker build -t node-playground .
docker run --rm -p 127.0.0.1:8080:3001 node-playground
```

Open [http://localhost:8080](http://localhost:8080). The container listens on `PORT` (default `3001`) and sets the isolation headers. Point the reverse proxy at this port for both the editor and its wildcard preview hosts. See [Static deployment](#static-deployment).

## Run a GitHub repository or Gist

Choose **Project → Open from GitHub…**, paste a public repository, GitHub folder or Gist URL and follow **Open project in new tab**. Copy the new tab's URL to share it. The playground loads a temporary copy. Review the project and click a script in the terminal. For a custom command or a standalone file, click **Run project** in the terminal. The original workspace stays separate.

You can also build links directly on your playground host.

| Source | Link |
| --- | --- |
| Default branch | `/?github=OWNER/REPO` |
| Specific branch, tag or commit | `/?github=OWNER/REPO&ref=REVISION` |
| Subfolder as project root | `/?github=OWNER/REPO&ref=main&path=examples/server` |
| Gist | `/?gist=GIST_ID` |
| Gist revision | `/?gist=GIST_ID&ref=REVISION` |
| Custom run command | `/?github=OWNER/REPO&command=npm%20ci%20%26%26%20npm%20test` |

URL-encode parameter values. For a branch containing a slash, specify `ref=feature%2Fdemo` directly. Pasted GitHub folder URLs treat the first segment after `tree/` as the ref. A custom command replaces the whole suggestion, including dependency installation. Keep credentials out of URLs.

Reloading fetches the source again. Pin a commit or Gist revision for a stable bug report, or use **Share** to capture your edits. Imports use unauthenticated GitHub requests from the editor, subject to GitHub rate limits. They do not expand network access for project scripts. Imports support up to 500 files and 10 MiB. Choose a smaller folder if needed. Submodules, symbolic links and incomplete GitHub trees are unsupported. The browser runtime's package limitations still apply.

## Try an npm package and add a README badge

Choose **Project → Try an npm package…** or link to a package on your playground host. For example, [try is-number 7](http://playground.localhost:4195/?npm=is-number@7.0.0) on the local server. A scoped package works too, as in `/?npm=%40scope%2Fname%401.2.3`. A version or tag is optional. Only registry package names are accepted.

The temporary project includes a manifest and an editable `index.mjs` that prints the module's exports. **Run project** installs and imports it. Review the package and command before running them. An optional URL-encoded `command` replaces the full launch command.

Use **README badge → Copy Markdown** in the npm or GitHub dialog. For an edited project or checkpoint, use **README badge** in the sharing dialog. The generated Markdown links to this playground host, so choose a host your readers can reach.

## Share a reproduction

Choose **Project → Share…**, review the files and set the command to run from `/workspace`. For example, use `npm ci && npm test` to reproduce a failing test with a lockfile. Click **Create link** and **Copy**. Include the expected and actual results in the bug report. Use a publicly reachable playground deployment when sharing outside your machine.

The URL fragment contains gzip-compressed project data, including selected binary files, empty folders and the run command. Anyone with the link can read it. Review files and commands for secrets. Common credential files such as `.env` and `.npmrc` start unchecked. Installed `node_modules` are omitted. Links support up to 2,000 entries, 2 MiB of serialized JSON and 64,000 fragment characters. Some issue trackers and chat clients truncate long URLs.

Recipients can inspect files before running a script or editing a custom command. A link opens a temporary copy. Refreshing discards edits and restarts from the link. Save a checkpoint or generate a new link to keep changes.

### Executable bug reports

For a quick trial, open [the report picker](http://playground.localhost:4195/?report) on the local server. Choose **Try example report** and click **Reproduce**. The [example](./examples/books-report.json) returns HTTP 404 even though **Database → books** shows a row. Change `books.length ? 404 : 200` to `books.length ? 200 : 404`, save a checkpoint and click **Reproduce** again.

1. Choose **Project → Bug report…**, **Bug report…** in the HTTP client, or the share icon beside a checkpoint followed by **Bug report**.
2. Verify the command runs from `/workspace` in a clean copy. For a CLI issue, specify an expected exit code (default 0) and optionally the text it should print. For an HTTP issue, enter the server command plus a single request such as `GET /books` or `GET http://localhost:4004/odata/v4/catalog/Books`. With no port the first listening HTTP server is used.
3. Give the report a title, describe the observed result and set the expectation. For HTTP, the default is any 2xx response. You can require a particular status and text in the body. Review the file selection and click **Create report link**. Use **Open report** to check it, then **Copy** to share it.
4. Open the link, review the files and command and choose **Reproduce**. This stops running jobs in the copy and runs the command against the current files. The result shows whether the exit code and output or HTTP response matched. Edit the code, checkpoint a proposed fix and run the same check again.

The link contains the reviewed source and the check in its URL fragment. Creating it does not upload the report. The recipient needs access to a playground deployment. A localhost link works on another machine only if it serves the playground at the same address. Opening a link runs no project commands.

#### Install once and reproduce offline

For example, start Bookshop React with `cds w`, send `GET http://localhost:4004/odata/v4/catalog/Books` in the HTTP client and choose **Bug report…**. Enter the expected text `Wuthering Heights`. The suggested command includes the project directory, the installed CLI version and the lockfile-based install.

```sh
cd "./bookshop" && npm install -g @sap/cds-dk@10.2.1 && npm ci && cds w
```

Leave **Install dependencies once per browser** checked. On the first **Reproduce**, npm needs a connection. After **Dependencies ready** and [offline caching](#working-offline), the recipient can disconnect, reopen that exact link in the same profile and click **Reproduce**. Only `cds w` runs in `/workspace/bookshop` before the request. Reopening starts from the original source. Choose **Keep as session** to resume edits later.

- The option recognizes a leading `npm ci`, `npm install` or `npm i`, optionally preceded by a project directory change and a pinned global tool install. A pinned global install alone also works. The command under test follows `&&`. Clear the checkbox to test the install itself or repeat the entire command. Custom shell setup runs as written.
- The recipient's browser stores compressed packages and any generated lockfile in IndexedDB. A code edit reuses installed packages. Changes to package manifests, workspace manifests, npm configuration, the lockfile or the setup command can require a new install. Unused report caches can be reclaimed after 30 days. Saved sessions and checkpoints keep their referenced packages.
- Keep the lockfile for reproducible local dependencies. For large lockfiles, **Shorten link** omits the lockfile from the shared copy and changes `npm ci` to `npm install`. Versions may differ between recipients. **Restore lockfile** reverses the selection. Neither option edits your project.

If a tracker truncates long links, choose **Download JSON** and attach the file to the issue. Recipients can use **Project → Open report file…** or open `/?report` on the playground host. Files open in a temporary tab and have the same 2 MiB limit as the uncompressed link data. Reloading prompts you to select the file again.

The HTTP client removes common credential headers and masks matching query values when drafting a report. A saved `.http` or `.rest` file with recognized credential fields starts unchecked. Review request bodies, URLs, source files, command arguments and database exports for private data. A shared link contains the reviewed inputs. It does not include terminal logs, recorded traffic or a running database.

## Embed a runnable example

Choose **Project → Share… → Create embed** and copy the iframe markup into your site. The top-level page needs cross-origin isolation too. Use the isolation headers under Static deployment, retain the generated `allow="cross-origin-isolated"` attribute and allow the playground in the parent's frame policy. The editor and preview hosts must allow the trusted parent in their `frame-ancestors` policies. The development configuration permits the local playground origin. If framing succeeds without isolation, the embed offers a link to run in a new tab.

## Sessions

Click the project name in the header or choose **Project → Switch session…**. **New session** opens the starter files immediately. Your previous project stays in the list, including edits you haven't checkpointed. The playground uses a report title, package name, project folder or session number as a label. The pencil lets you set an optional name. Clear it to go back to the automatic label.

Switching sessions saves your project files, home directory, checkpoint history, working directory, selected file and run command. It stops servers and opens a fresh terminal. Open the playground root to resume the last session, or bookmark a session URL for this browser. Use **Share…** for a link to send to another person.

To work on a shared report, GitHub import or npm example over multiple visits, open the session menu and choose **Keep as session**. The session keeps its project files, home files, run command and local checkpoint history in this browser. Switching away also keeps a temporary project with edits, including edits made only in its home directory. Reopening the original link starts with the original source and an empty home. **Reset playground…** clears the active session’s home and installed packages and restores the starter project. Its checkpoints and the other sessions stay available.

Open **•••** beside any saved session to manage it.

- **Duplicate session** opens an independent copy with your current edits, working directory, home directory, installed packages and all checkpoint branches. The copy starts at the same place in history. Changes to its home files stay in the copy. Rename or delete a checkpoint in one copy without affecting the other.
- The storage breakdown counts project files, home files, compressed Git objects and compressed npm installations. It counts shared objects once within each session and shows how much is shared with other projects. The site estimate also includes the cached runtime and browser storage overhead.
- **Delete session…** asks before removing the project, its home directory, checkpoints and unshared packages. Close other tabs using the session first. Deleting the open session takes you to the most recently used remaining project. Deleting the last one opens fresh starter files.

### Portable session bundles

1. Choose **••• → Download session** to save a `.node-session` file. Leave **Include npm installations** checked to take the session’s global tools and each checkpoint’s local packages. Clear it for a smaller source-only backup.
2. On the receiving browser, open the playground and choose **Import session…** from the session menu. Select the file, review the summary and confirm. Import creates a new local session. The original project stays available.
3. Continue from the saved working copy or select another checkpoint. If you exported with **Bookshop React** selected, wait for **Available offline** in the session menu. You can now disconnect and run `cds w` directly in `/workspace/bookshop`. Open **catalog** on the CAP welcome page to see the books.

You can also import while offline. First [cache the playground](#working-offline) in the receiving browser. Once it shows **Runtime saved offline**, you can disconnect, reopen the same editor URL and import the full bundle. The receiving browser needs no previous npm installation.

**Treat a bundle as a private backup.** It contains the entire working copy, checkpoint history, drafts, saved commands and report details. Earlier versions may contain secrets you removed later. Installed packages can contain executable code. Inspect unfamiliar projects before running them. Import does not run commands. For a public reproduction, [share an executable bug report](#executable-bug-reports) with just the selected files.

Bundles preserve empty folders, binary files and the current position in history. They exclude the home directory, running processes, terminal output, browser credentials and the playground runtime. An imported session starts with an empty home. The reader checks the format, paths, history and package contents before saving. Version 1 accepts up to 512 checkpoints, 256 MiB per bundle, 64 MiB of uncompressed manifest data and 512 MiB each of expanded source history and npm installations.

## Checkpoints

Use **+** beside the branch icon in the header or press **Ctrl/⌘ + S** to checkpoint your current work. The server keeps running. The playground suggests a label based on changed files. Open **Checkpoint history** and use the pencil to rename any saved checkpoint. Clear its name to return to the automatic label.

- Use the arrows to go back and forward, or select any row to switch in the same tab. On narrow screens the arrows are inside the history menu.
- If you have edits, going back saves them as a **Draft** and returns to the last checkpoint. Go forward to recover the draft. Editing an earlier version and saving creates a branch. Both alternatives stay in the menu.
- To share a reproduction, use the share icon beside the version you want. Review the files and run command before creating a link. The link includes only that selection. Other checkpoints and local Git history stay in your browser.
- Choose **Checkpoint history → Compare checkpoints…** to see your edits beside the saved version. If you have no edits, the comparison starts with the current checkpoint and its parent when available. Choose two versions and a changed file to inspect. **Open copy** opens the base checkpoint in a temporary tab. **Delete base checkpoint** removes it after confirmation. Older snapshots are available here too.

Switching stops background processes, closes previews and restores the terminal's saved working directory. If that directory is missing, the terminal opens at `/workspace`. While the tab stays open, the runtime reuses installations whose directory, manifests, lockfiles and project npm settings match. It keeps up to three inactive `node_modules` directories, including their binaries and symlinks. No install or server starts automatically.

Global tools installed with `npm install -g` belong to the session. Installing, upgrading or removing a global CLI leaves the checkpoint clean. Switching checkpoints or choosing **Open copy** keeps the current tools, even at a checkpoint created before the installation. New sessions start with no user-installed tools. Local `node_modules` still follows the selected checkpoint.

Successful npm installs save compressed copies of packages in IndexedDB, separate from the Git files. They include executable permissions, links, binary files and npm's hidden lockfile. Identical images share storage. The playground reclaims unreferenced images on a later visit after a day.

If the saved installation is missing or incompatible, **Restore dependencies** suggests the command to run in the current folder while online. It uses `npm ci` when there is a lockfile and can reinstall the global CLI that started a checkpointed server. Shared links and report files omit installed packages. Checkpoints omit terminal output, live processes and in-memory database state. Save a SQLite copy in the project to include its data.

Checkpoints are local Git commits stored in IndexedDB for this browser and origin. They capture project files, including binary files and files unchecked for sharing. The playground saves empty folders, the active file, selection and run command alongside the commit. It never writes to the project's `.git` directory or pushes changes upstream.

The regular workspace resumes the selected checkpoint and autosaved files on reload. GitHub imports, Gists, shared links and independent copies each have separate histories. Reloading a temporary project still opens its original source. Use its history menu to return to a checkpoint. Resetting the playground leaves saved checkpoints intact.

## Developer tools

The preview starts with its tabs hidden. Click **Show developer tools** beside the close button to reveal Browser, HTTP, Database and Network. Click the icon again to return to the running page and hide the tabs. **Project → Developer tools** also opens the tools without a running server.

- **HTTP** sends a request to a sandbox server. Select a port and enter a path, or use an explicit local HTTP URL. Supply headers one per line and an optional body. The client shows status, timing, headers and up to 256 KiB of response text. Switch between formatted JSON and raw text. **Save .http** creates a project file. In a `.http` or `.rest` file put the cursor in a request and use **Send request** or **Ctrl/⌘ + Enter**. Separate requests with `###`.
- **Database** lists live SQLite connections, including CAP's in-memory database, SQLite project files and an empty scratch database. Select a table or view to browse rows. Click a writable cell in a table with a primary key to edit it, or run SQL with **Ctrl/⌘ + Enter**. Changes to live connections affect the application immediately. Project files open as independent copies. **Save .sqlite** creates a new file, and **Download** exports it to your device. Queries display up to 100 rows or 1 MiB and long queries are interrupted after about three seconds.
- **Network** records the latest 100 HTTP requests from the preview and the HTTP client to sandbox ports. Filter by method, URL, port or status, then inspect headers, timings and up to 32 KiB of each text body. Use **Open in HTTP** to edit a request or **Replay** to send it again, including writes. Credentials may need to be supplied again. External browser traffic, npm downloads and internal sockets are outside this view. Pause recording or clear it at any time.

A saved SQLite image can seed a script. For example, `new (require('node:sqlite').DatabaseSync)('database.sqlite')` opens the project file relative to the process directory. Committed changes are copied back to the virtual project after the current turn or when the connection closes. Use one writer per file. A database opened as `:memory:` remains transient until you export it.

A request file can contain several examples.

```http
GET /odata/v4/catalog/Books?$top=3
Accept: application/json

### Create a book
POST /books
Content-Type: application/json

{"title":"The Raven"}
```

To run a project and query it from your own Vite app, see the [browser sandbox SDK](../../node/README.md#sandbox-sdk).

## Working in the playground

The terminal opens in `/workspace` with `index.js`, `src/server.js` and `package.json`. Edits autosave in this browser and reach the virtual filesystem before the next command.

Each session has a virtual home at `/home`. Use `cd` or `cd ~` to go there and `cd /workspace` to return to the project. The playground saves home files such as `~/.npmrc`, `~/.cdsrc.json` and `~/.config` in IndexedDB. They survive reloads, offline restarts and session switches. Global npm tools live under `/usr/local` and are restored with the session.

For example, run `npm config set fund=false --location=user`, switch to a new session and return. Run `npm config get fund` to see the saved setting. A checkpoint switch leaves the current home intact.

Home files stay out of the editor, Git history, **Open copy**, shared links, bug reports and portable session bundles. Programs and npm scripts you run in the session can read those files. Avoid storing secrets in a session where you run untrusted code.

The playground skips npm’s generated download and npx caches, logs and update marker under `~/.npm`, plus live CAP registrations such as `~/.cds/services/4004.json`. These files last for the current runtime. Other settings under `~/.npm` and `~/.cds` persist.

The playground translates saved working directories from older sessions and bundles when opening them. If a custom script uses an absolute project path such as `/home/bookshop`, update it to `/workspace/bookshop` or use a relative path.

- Run `code .` or `code src` to open a folder above the terminal. The explorer button collapses the file tree. Use the editor’s **•••** menu for file actions. Choose **Project → Open editor** to return to the editor without running a command.
- Choose **Project → Reset playground…** to restore the starter files and return to the terminal. Reset replaces the files shared by tabs in this browser and stops processes in the current tab. Other tabs keep their in-memory copies until reloaded.
- The terminal lists each root `package.json` script as a clickable `npm run` command with the script beside it. With declared dependencies and no installed modules, the shortcut first runs `npm ci` with a lockfile or `npm install` without one. Hover over the shortcut to see the full command.
- Try [CAP Bookshop](http://playground.localhost:4195/?github=capire/bookshop) on the local dev server. Click **npm run start** and open **vue** in the preview. The watch script requires the CDS CLI. Install it separately if the project does not provide it.
- Run `npm start` in a new project to preview the sample server. Close the preview and click **Show preview** in the terminal header to reopen it without restarting the server.
- Swipe left on a file or folder to reveal **Rename** and **Delete**. Swipe right or tap the row to dismiss. Drag the terminal header to resize it. Click **−** to minimize it. Click **Terminal** to maximize or restore it, or use the up arrow on the minimized bar.
- Install the app from a supporting browser for a standalone window. Where available, enable the window controls overlay to put the playground header in the title bar.
- Use **+** for a file or right-click a folder or blank space to create a file or folder. Press Enter to save an inline name, or Escape to cancel. Nested names such as `lib/math.js` create missing folders.
- Right-click an item to rename, delete, copy its virtual path or open its directory in the terminal. Drag files or folders within the explorer to move them. Drop local files to import copies. Existing names are protected.
- **Collapse all folders** folds the tree without closing the active file. Click a folder to expand it again.
- The editor loads Shiki grammars on demand. Highlighting covers JavaScript, JSX, TypeScript, TSX, JSON, HTML, XML, CSS, SQL, YAML and Markdown. CDS files, unknown formats and files over 150,000 characters use plain text.
- Use the arrow keys to navigate, F2 or Enter on macOS to rename, Ctrl/⌘ + B to toggle the explorer, and Ctrl/⌘ + P to find files. Drag the explorer edge to resize it. Folder expansion and width are remembered in this browser.
- Empty project folders persist across reloads. The explorer expands dependency folders on demand and keeps their contents read-only.
- **Stop** or Ctrl+C interrupts a running command. When idle, **Stop server** stops the displayed server or the most recent one if no server is selected. Ctrl+C preserves the normal copy shortcut for selected text and clears a pending terminal draft first.
- Use `node index.js` in the terminal to run a script or `rolldown index.js` to bundle it and open a preview. Substitute your entry file as needed.
- Choose **Project → Examples**, select an example and click **Run example** to add it to the current project. D3 and React install dependencies in `/workspace`. Existing entries are reused. After installation, run `rolldown chart.js` or `rolldown index.jsx` from `/workspace` to rebuild offline.
- **CAP bookshop** installs the global CDS toolkit, creates `/workspace/bookshop`, then runs `cds init --add nodejs,sample && cds serve` inside it. Subsequent runs reuse the generated project. When the saved bookshop has a package-lock.json and no installed dependencies, the example runs `npm install` before starting CAP. Edit the service and run `cds serve` to restart it.

### Watch the bookshop and its React catalog

To try branching from a tiny sample in a new workspace, run these commands first.

```sh
npm install -g @sap/cds-dk@10.2.1
cds init bookshop
cd bookshop
cds add nodejs,tiny-sample
```

Click **+**. Then run `cds add react --into catalog` and `npm i`. Click **+** again and optionally name this checkpoint **Bookshop React**. Run `cds w`, open the catalog, go **Back** to the tiny sample and **Forward** to React. You can also skip the second **+** and let **Back** save a draft.

After running the CAP bookshop example, click **Stop server** to release port 4004 before starting `cds watch` or `cds w` in `/workspace/bookshop`. You can also add a React app and start both together.

```sh
cds add react --into catalog
npm install
cds w
```

For an offline restart, finish the install while online and check for **Available offline** in the session menu. You can switch sessions or close Chromium. Reopen the editor URL in the same browser profile, select the Bookshop session and its React checkpoint, then run `cds w` directly in the restored `/workspace/bookshop`. If only LiveReload on port 35729 started, stop that process before retrying `cds w`.

Open **catalog** on the CAP welcome page, or visit `/catalog/` on the port 4004 preview origin. The React app and OData service share that origin. To run a separate preview while CAP is running, use `npm run dev -w catalog`. It serves the app on virtual port 5173 and forwards `/odata` to CAP.

- Edits in the playground reach the watcher after a short pause. The installed Vite React plugin handles compatible component edits with Fast Refresh, and CSS changes update the stylesheet in place. Entry point and shared dependency changes can reload the page.
- CDS, service and seed data edits restart CAP and reload connected pages. **Restarting resets the in-memory database.** If the model fails to compile, fix it in the editor and the watcher will retry.
- Use **Stop server** or `kill <pid>` to stop watching. Run `ports` to find the PID.

For standalone projects with an `index.html`, `npm run dev` with a `vite` script starts [browser Vite](../../node/runtime/vite-browser/README.md). The editor supplies Vite. Its dependency optimizer reads installed packages from the shared filesystem and prebundles them with browser Rolldown. Local JS and TypeScript modules and imported CSS support HMR. Restart the preview after dependency installs.

The installed CDS toolkit runs its own watch command, chooses which files to watch, forks its service process and discovers Vite apps. CAP uses the virtual `~/.cds/services` registry and starts its LiveReload server on port 35729 by default. Other processes can read the generated service bindings while CAP runs. The registry lives outside the project, so starting a server alone keeps the checkpoint clean. The LiveReload client connects over a MessagePort. The terminal does not forward interactive watch commands like `rs`.

Both standalone and watched previews run Vite with project config and plugins on a separate origin. The Vite CLI and imported `createServer()` share a middleware adapter. Plugins can exchange custom HMR messages with each preview. Both modes support virtual HTTP loopback proxies and rewrites defined in Vite config. Deployment builds remain unsupported.

Use `help` for terminal commands and the arrow keys for history. The worker loads npm and npx in the background. Installing new packages from the registry needs a connection.

### On phones

At 760 CSS pixels wide or less, tap the filename to open code or **Show preview** in the terminal bar to return to the live preview. The explorer slides over the workspace and closes when you pick a file. Swipe left on a file or folder to reveal **Rename** and **Delete**. Swipe right or tap the row to dismiss. Drag the terminal header up or down to switch between the minimized bar, partial drawer and full terminal. The terminal label and the minimize and restore buttons work without dragging.

Tap a script in the terminal to run it. Use **Project** for examples and imports, and **•••** for file actions and the full terminal.

### After a reload

The explorer restores regular project files from IndexedDB for the same browser profile and editor origin, including the port. The last selected file is remembered per tab. Tabs have separate running processes and share saved files. Reload to pick up another tab's changes. If two tabs edit the same file, the last save wins.

### Working offline

The editor caches its static build and runtime, including npm, Git, SQLite and Vite. In development it prepares a production build in memory so offline startup works without the Vite dev server. Open the editor origin directly, for example `http://playground.localhost:4195/`, using the same port. The initial redirect from `localhost` needs the server.

Before going offline, open the playground on the receiving device and wait for **Runtime saved offline** or **Available offline** in the session menu. This prepares the standard preview ports 4004, 35729 and 5173. Each session uses an isolated Vite origin. The playground also prepares two spare origins. A session without its own cached Vite host uses a spare the first time you start Vite offline. Working with plain Node packages uses neither spare. The next online visit replenishes them. Further projects may need an online visit to start Vite. Other preview ports must have been opened online at least once. If another tab occupies the same port, its alternative hostname needs a connection on first use. External resources, new npm downloads and GitHub imports still need the network.

The browser can evict data when storage is low. Clearing site data removes local sessions, checkpoints, installation images and cached runtime files. Keep a separate copy of important work. Outside the saved npm trees, symlinks, file permissions and the `.git`, `.npm` and `.cache` folders remain temporary.

## HTTP previews

When a process listens on a virtual port, the Preview panel lists its origin. Click a link to open the server in a new tab. Use `ports` in the playground terminal to list jobs and their listeners, `preview 4004` to switch the embedded preview, or `kill <pid>` to stop a process. Keep the playground tab open.

The first listener on port 4004 gets `http://4004.playground.localhost:5173` when Vite runs on 5173. A Web Lock reserves that name across tabs of the editor in the same browser profile. A second tab gets `http://4004-<id>.playground.localhost:5173` and keeps it until the listener stops.

Links work in the browser running the process. There is no TCP listener for curl or another device. Old links to a reused name reach the new listener. Browser storage for that origin can persist across restarts. Use test credentials only.

## Browser architecture

- Project code runs in opaque sandbox workers. The [supervisor](../../node/runtime/supervisor.js) groups a command and its children under a single terminal PID for preview and stop controls. The editor owns the port registry and preserves watched preview URLs while a child restarts.
- `child_process.fork()` supports virtual Node scripts, arguments, working directory, environment, inherited output and message IPC. A child receives its PID asynchronously. Run `ps` or `ps -o pid=` to list virtual PIDs, including children. Use `ps -o pid,ppid,comm` to see each parent PID and entry file. Root processes have parent PID 0.
- `spawn('node', ['script.js', ...args])` and `execFile()` pass arguments literally. They use the same virtual PIDs, working directories, environment and signals as `fork()`. By default, spawned children expose writable stdin and separate readable stdout and stderr. Use `child.stdin.end(data)` to send input and EOF, or `fork(file, { silent: true })` for pipes with IPC.
- `exec()` uses the playground shell for quoting, variable expansion, `&&` and output redirection. Its callback receives buffered stdout and stderr. Use `command -v <name>` to check how the shell resolves a command. Native executables, custom file descriptors and full shell syntax are unavailable.
- The bundled npm and npx executables are in `/opt/bin` on the virtual `PATH`. Terminal commands such as `npm start` run npm, the script shell and the server as separate virtual processes. Use `ps -o pid,ppid,comm` to see the tree and `kill <pid>` with the PID printed at startup to stop the whole job. For example, `execFileSync('npm', ['pkg', 'get', 'version'], { encoding: 'utf8' })` reads the current package version. Subprocesses can install packages and change the virtual project. npm and its scripts run in separate opaque Node sandboxes. The unmodified npm CLI uses its own HTTP client, cache, integrity checks and tarball extraction. Node runs at `/usr/local/bin/node`, so npm derives the global prefix `/usr/local` without configuration. The playground allows two minutes for foreground commands, including network retries.
- npm uses its defaults. Lifecycle scripts run in the sandbox and can edit project files. Use `npm install --ignore-scripts` to skip them. npm can check for updates and submit dependency names and versions to the registry for auditing. Registry POSTs go through the editor server so the browser can read the audit report. Downloads go directly to the registry. Logs are available in `/home/.npm/_logs`.
- `spawnSync()`, `execSync()` and `execFileSync()` use the same virtual commands. Only the calling worker waits. Output defaults to buffers, or use `encoding: 'utf8'` for strings. Set `input` for stdin, `timeout` in milliseconds and `maxBuffer` in bytes per output stream (default 1 MiB). A timeout or overflow force-stops the child. `spawnSync()` returns the status, signal, output and any launch or limit error. The exec variants throw on failure. Inherited output is forwarded after exit.
- `process.kill(pid, signal)` and `child.kill(signal)` send virtual signals. Use `process.kill(pid, 0)` to check a positive PID. Missing processes raise `ESRCH`. Handlers registered with `process.on()` or `process.once()` can handle `SIGTERM`, `SIGINT`, `SIGHUP`, `SIGQUIT`, `SIGUSR1` and `SIGUSR2`. An unhandled signal terminates the worker. `SIGKILL` always forces termination. Signals are confined to this playground runtime.
- Terminal `kill <pid>` sends `SIGTERM` to that process and its descendants. Use the PID from `ports` to stop the entire job. Ctrl+C sends `SIGINT` to a foreground Node job. Both allow up to one second for cleanup. Use `kill -9 <pid>` to stop the subtree immediately.
- `fs.watch()` and `fs.promises.watch()` observe writes in the shared project filesystem. Referenced watchers and timers, child processes and listening servers can keep a job alive. Use `unref()` or `{ persistent: false }` for watchers that should allow the process to exit. A standalone watcher appears in `ports` with a dash in the port column. Use `kill <pid>` to stop it.
- A hidden document on each preview origin registers a service worker and connects to the editor via a MessageChannel. The worker can rediscover this document after suspension. Requests and responses travel within the browser. External scripts and other network resources load normally under browser policies.
- The editor's own service worker lets editor code read virtual APIs. Previously initialized origins can reload from the cached bootstrap while offline. A new hostname needs access to the static files first.
- The editor and its previews use distinct origins on the same site. Chrome opens the application URL directly. Safari partitions service workers by top-level origin, so a standalone preview redirects to a full-window frame at `/__preview-tab.html` on the editor host. The address bar keeps the requested URL in the fragment. Navigation inside the frame does not update that fragment.
- HTTP Basic challenges from a preview open a sign-in dialog in the playground tab. The bridge retries the original request once and shares credentials across tabs for that listener. Sign out clears credentials for all listeners. Requests with explicit authorization or omitted credentials bypass the dialog.
- The preview owns the root service worker scope and reserves `/__preview.html`. Watch mode also reserves `/__reload.js`. Preview pages connect to the editor using a MessagePort transferred through the service worker. Preview responses stream to the browser. The service worker buffers request uploads for authentication retries and buffers HTML navigations that need a live reload or socket client.
- Virtual `net.Server` and `net.Socket` use MessagePorts for loopback byte streams. The `ports` command includes raw TCP listeners. Only HTTP listeners get browser previews.
- The installed `ws` package handles WebSocket handshakes, frames and control messages using HTTP upgrades and duplex sockets. Node clients can connect across jobs. For browser previews, `/__socket.js` forwards messages to a client in the server worker and requires `ws` to resolve from the entry point. Preview connections are limited to the same job. TLS and per-message compression are unsupported.
- The playground sets `fetchOrigins` in [fetch-origins.js](fetch-origins.js) to allow `https://registry.npmjs.org` for every sandbox process through `fetch()`, `node:http` and `node:https`. The bridge forwards `Accept`, `Content-Type` and `Content-Encoding` to this origin. Add exact origins there to enable other APIs. All paths and methods on an allowed origin are available to scripts. Direct requests use browser CORS. The bridge omits credentials and blocks redirects.
- For virtual loopback, `http.request()`, `http.get()`, `fetch` and browser previews share the HTTP/1.1 parser and virtual sockets. A connection carries one request and response or a protocol upgrade. Keep-alive pooling and pipelining are unsupported. The client supports chunked uploads, streamed responses, cancellation and inactivity timeouts.
- Install Express with `npm install express` for standalone apps. In [Bookshop](http://playground.localhost:4195/?github=capire/bookshop), `npm install` pulls in Express through CAP. Some middleware may require Node APIs the playground does not provide.

## Static deployment

Serve the same build at the root of the editor host and its wildcard subdomains. For example, use `play.example.com` and `*.play.example.com` with wildcard DNS and TLS. A listener on port 4004 will appear at `https://4004.play.example.com`. The previews work on a static host.

For npm audits, the editor host must also serve the same-origin `/__fetch/registry/` POST route. Vite development and preview use [fetchProxy](../../node/runtime/fetch-proxy.js). The Docker image includes the equivalent [nginx configuration](default.conf.template). If you deploy the static files separately, configure that route on your reverse proxy, preserve Fetch Metadata headers, and use HTTPS. Without the route, package downloads still work but audit reports are unavailable.

Serve the service worker and JavaScript files with their correct MIME types. Keep the editor cross-origin isolated for Rolldown and allow the editor to embed the preview bootstrap. The static build was tested with these headers.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: cross-origin
```

If you set a `frame-ancestors` policy on the bootstrap, allow the exact editor origin. GitHub Pages alone does not provide the required wildcard routing and header configuration.

## Tests

Run `npm test -w node-playground` for the browser suite. Run `npm test -w node-playground -- projects.spec.js session-transfer.spec.js offline.spec.js` to check links, duplication, storage cleanup and portable bundles. The offline tests cover reopening the original Chromium profile, transferring a session before or after disconnecting, and reproducing a Bookshop link in a fresh profile after one online setup. They run `cds w`, follow the **catalog** link and check the OData response, all five rendered books and the absence of npm requests offline.

Set `PLAYGROUND_LIVE_UI5=1` to also load UI5 from the public CDN, verify catalog records and edit and save a draft in the admin app. The regular draft test sends the same multipart operations locally.

Set `PLAYGROUND_CHANNEL=chrome` to test installed Chrome. Set `PLAYGROUND_BUILD=1` to test the production build. The test registry fixtures are saved npm responses containing package metadata and tarballs. Tests reuse them to speed up installation and fall back to the live registry on cache misses. The playground stores installed files separately in browser storage. Use `PLAYGROUND_REGISTRY=record` to refresh them and `PLAYGROUND_REGISTRY=replay` to require them.

Run `npm test -w node-playground -- -c partition.config.js` to exercise Chromium's default third-party storage partitioning. Playwright normally disables it.
