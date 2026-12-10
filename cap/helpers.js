import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'url';
import cds from '@sap/cds';


export const resolve = (path, parent) => { try {
  parent &&= pathToFileURL(parent)
  const require = createRequire(parent ?? process.cwd() + "/index.js");
  try {
    return require.resolve(path);
  }
  catch {
    // try ESM resolution as fallback - no parent support, but covers wildcards
    return fileURLToPath(import.meta.resolve(path));
  }
} catch (e) {
  if (e.code === 'MODULE_NOT_FOUND' || e.code === 'ERR_MODULE_NOT_FOUND') return;
  else throw e;
}};


export function cdsEnv() {
  const nodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const { env } = new cds.constructor();
    // Keep host paths and build-time plugin implementations out of the browser.
    delete env._sources;
    delete env._home;
    for (const plugin of Object.values(env.plugins ?? {})) delete plugin.impl;
    return env;
  } finally {
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }
}
