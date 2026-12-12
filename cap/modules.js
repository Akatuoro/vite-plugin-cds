import path from 'node:path';
import { sqliteDriver, nodeSqliteDriver } from './sqlite.js';
import { existsSync } from 'node:fs';
import { resolve } from './helpers.js';

const protocols = '@sap/cds/lib/srv/protocols/';

// Discover only implementations selected by the project. requires.kinds also
// lists optional providers that may not be installed or browser-compatible.
export function discoverModules(env, modules = []) {
  const entries = new Map();
  function add(id, target = id) {
    if (typeof id !== 'string' || !id || typeof target !== 'string' || !target) {
      throw new TypeError('cap({ modules }) expects module IDs or an ID-to-module mapping');
    }
    entries.set(id, target);
  }

  // These lookups originate in CAP itself and have no cds.env entry.
  add('@sap/cds/lib/srv/factory');
  add('@sap/cds/lib/env/defaults');

  const { requires = {} } = env;
  const { kinds = {} } = requires;
  function service(config) {
    const seen = new Set();
    while (config && !config.impl) {
      const kind = typeof config === 'string' ? config : config.kind;
      if (!kind || seen.has(kind)) return;
      seen.add(kind);
      config = kinds[kind];
    }
    if (typeof config?.impl !== 'string') return;
    add(config.impl);
  }
  service(kinds['app-service']);
  for (const [name, config] of Object.entries(requires)) {
    if (name !== 'kinds') service(config);
  }

  for (const [name, config] of Object.entries(env.protocols ?? {})) {
    if (!config) continue;
    const impl = config.impl ?? './' + name;
    if (typeof impl !== 'string') continue;
    // CAP resolves relative adapters beside its protocols/index.js. Some
    // protocol names (e.g. odata-v2) have no built-in adapter.
    const id = impl.startsWith('./') ? protocols + impl.slice(2) : impl;
    if (config.impl || existsSync(resolve(id))) add(id);
  }

  if (Array.isArray(modules)) {
    for (const id of modules) add(id);
  } else if (modules && typeof modules === 'object') {
    for (const [id, target] of Object.entries(modules)) add(id, target);
  } else {
    throw new TypeError('cap({ modules }) expects an array or an ID-to-module mapping');
  }

  // SQLite selects its driver dynamically. Route the Node default to WASM.
  if ([...entries.values()].includes('@cap-js/sqlite')) {
    if (!entries.has(sqliteDriver)) add(sqliteDriver);
    if (!entries.has(nodeSqliteDriver)) add(nodeSqliteDriver, entries.get(sqliteDriver));
  }
  // CAP runs with /home as its working directory, independently of Vite's root.
  return Object.fromEntries(Array.from(entries, ([id, file]) => [
    id.startsWith('.') ? path.posix.join('/home', id) : id,
    file.startsWith('.') ? path.resolve(file) : file,
  ]));
}
