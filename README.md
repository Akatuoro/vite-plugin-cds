# CAP in the Browser

A [vite](https://vitejs.dev/) plugin for bundling [@sap/cds](https://cap.cloud.sap/).

<img width="2672" height="1522" alt="On the left: Page with title 'CDS Plugin Test', a compile result, an OData response and a compile result from a worker. On the right: DevTools Console calling cds.compile, await INSERT.into and await cds.ql" src="https://github.com/user-attachments/assets/e037669f-3814-437b-b5b0-c1ff3cb0ab04" />


## Browser playground and SDK

Run `npm start -w node-playground` from this repository and open the URL Vite prints. The [Node playground](./test/node/README.md) runs CAP Bookshop, npm and a virtual terminal in the browser. Keep separate [project sessions](./test/node/README.md#sessions), transfer them with [portable bundles](./test/node/README.md#portable-session-bundles), reopen installed Git checkpoints [offline](./test/node/README.md#working-offline), inspect HTTP requests and live SQLite data, or share an [executable bug report](./test/node/README.md#executable-bug-reports).

Use the [sandbox SDK](./node/README.md#sandbox-sdk) to mount files, run commands, query a virtual server and restore checkpoints from your own Vite app.

Share a bug report as a self-contained link. The recipient can review the code, [install dependencies once and reproduce offline](./test/node/README.md#install-once-and-reproduce-offline), then test a fix against the same CLI or HTTP check.

## Usage

Install following dependencies for a functional runtime:

```sh
npm install --save-dev vite vite-plugin-cds @sap/cds @cap-js/sqlite @sqlite.org/sqlite-wasm express
```

Configure the plugins in your vite config:

```js
// vite.config.js
import { defineConfig } from 'vite'
import { node, cap } from 'vite-plugin-cds'

export default defineConfig({
  plugins: [ node(), cap() ],
  root: './',
})
```

In your frontend vite app, you can now compile a model and start the cds runtime:

```js
import cds from '@sap/cds'
import sqlite from 'better-sqlite3'
import express from 'express';

//======= compile a csn model =======
const csn = cds.compile(`
entity my.Books {
  key ID: Integer;
  title: String
}
service CatalogService {
  entity Books as projection on my.Books;
}`);
console.log(csn.definitions)

//======= start a cds server =======
await sqlite.initialized // wait for sqlite3-wasm to be ready (part of polyfill)

cds.model = cds.compile.for.nodejs (csn);
cds.db = await cds.connect.to('db');
await cds.deploy(csn).to(cds.db);

const app = express();
await cds.serve('all').from(csn).in(app);

const response = await app.handle({url: '/odata/v4/catalog/Books'}) // part of polyfill
console.log('response', response);
```

> [Example App](./test/cap-plugin)

Known limitations:
- `cds.context` is not unique per request / transaction, see [asynchronous context tracking](./cap/README.md#asynchronous-context-tracking)

### Import cds model files in your vite app

Add the `cds` plugin to your vite config.

```js
// vite.config.js
import { defineConfig } from 'vite'
import { cds } from 'vite-plugin-cds'

export default defineConfig({
  plugins: [ cds() ],
  root: './',
})
```

In your vite app, you can now import cds model files.

```js
import cdsModel from './index.cds';
```

> [Example App](./test/cds-plugin)

### Vite apps with `cds watch`

This plugin previously also supported starting vite frontend apps together with `cds w`.
The functionality has meanwhile been integrated into `@sap/cds-dk`, but still works the same:

Add a `vite.config.js` to any frontend application in the `app/` folder of your CAP project.

```
app/
  browse/
    index.html
    vite-config.js
db/
srv/
package.json
```

The index.html is now served automatically via vite when you run:

```sh
cds watch
```
