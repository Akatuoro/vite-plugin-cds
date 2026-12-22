# Checkpoint timing

## Playground workflow

From the repository root, run the production browser benchmark with the workspace dependencies and Playwright Chromium installed.

```sh
PLAYGROUND_BUILD=1 npm test -w node-playground -- -c bench --reporter=list
```

In a fresh browser context this creates the CAP tiny sample, checkpoints it, adds the React catalog, installs dependencies and starts watch. It measures the first checkpoint, the first switch away (including a draft and stopping the server) and the first switch back. Five warm switches in each direction and five warm saves follow. The final watch command checks that the catalog can start again.

Times are milliseconds from the in-page button click until the playground reports Ready. They include Git, IndexedDB, filesystem replacement and editor updates. Installation and server startup run separately. Treat the results as local measurements, since browser, hardware and dependency versions affect them.

## In-memory Git experiment

Run from the repository root with the workspace dependencies and Playwright Chromium installed.
Use a clean checkout. The runner reads all regular files except Git metadata into a fresh browser page.
It neither runs Bookshop code nor writes to the checkout.

```sh
bookshop=$(mktemp -d)
git clone https://github.com/capire/bookshop.git "$bookshop"
git -C "$bookshop" checkout 73f626cffc7c5489505b20f1bca504de4c59f8dc
npm install --prefix "$bookshop" --ignore-scripts --no-audit --no-fund
node test/node/bench/git.js "$bookshop"
```

The install generates a lockfile and populates node_modules. Dependency versions can change between installs.
The benchmark uses the playground's InMemoryFS and the browser build of isomorphic-git.
It keeps Git metadata in /checkpoints outside /home and gives each commit a private ref.
Only Git sees the full browser Buffer implementation in this isolated page.
The filesystem adapter excludes node_modules from directory listings.
The initial file list and changed paths are supplied to staging, including ignored files such as package-lock.json.

The first sample includes Git initialization. Each of 50 iterations edits srv/cat-service.js,
commits the changed path, checks out the original and the edit, stages all project paths
after a second edit, then saves a draft before switching away and recovering it.
The runner checks restored content outside the timed sections and exercises a separate
branch with a deletion and a binary addition. It verifies all remaining files including dependencies.

This measures in-memory Git operations only. It excludes bundle loading, file import,
change detection, IndexedDB persistence, editor updates and server lifecycle.
Git trees omit empty directories. A production integration would need separate metadata
for these, the active file and the launch command. Private refs and ignored files must
stay local unless explicitly selected for sharing.
