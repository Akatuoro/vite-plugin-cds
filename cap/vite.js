import path from 'path';
import { fileURLToPath } from 'url';

import { dynamicRequire } from '../dynamic-require/vite.js';
import { discoverModules } from './modules.js';
import { resolve, cdsEnv } from './helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const noop = path.join(__dirname, '../node/shims/noop.js');

const entry = resolve('@sap/cds');
const cdsLib = path.dirname(entry);
const bootstrap = `require(${JSON.stringify(path.join(__dirname, 'shims/load-cds-env.js'))});`;

/**
 * Vite plugin for importing `@sap/cds` and related packages.
 * @param {{ modules?: string[] | Record<string, string> }} [options] Additional module IDs or runtime ID to import mappings.
 * @returns {import('vite').Plugin[]} Vite plugin object
 * @example
 * // vite.config.js
 * import { defineConfig } from 'vite'
 * import { cap, node } from 'vite-plugin-cds';
 * export default defineConfig({
 *   plugins: [ node(), cap() ],
 *   root: './',
 * })
 * 
 * // index.js
 * import cds from '@sap/cds';
 * const model = `
 * service CatalogService {
 *   entity Books {
 *     key ID: Integer;
 *     title: String;
 *   }
 * }`
 * const csn = cds.compile(model)
 * await cds.serve('all').from(csn)
 */
export function capVite(options = {}) {
  const env = cdsEnv();
  return [
    capPlugin(env),
    dynamicRequire({ target: discoverModules(env, options.modules) }),
    dynamicRequire({ target: '@sap/cds-compiler/lib/**/*.js', isolated: true }),
  ];
}

function capPlugin(env) {
  return {
    name: 'cap',
    enforce: 'pre',

    transform(code, id) {
      if (id.split('?', 1)[0] === entry) return { code: bootstrap + '\n' + code, map: null };
    },

    resolveId(id, importer) {
      if (id === 'virtual:cds-env') return id;
      if (id === '@cap-js/cds-test') return noop;
      if (id.endsWith('cds-test.js') || id.endsWith('cds-test')) {
        if (resolve(id, importer) !== path.join(cdsLib, 'test/cds-test.js')) return null;
        return noop;
      }
      if (id.includes('auth') && resolve(id, importer) === path.join(cdsLib, 'srv/middlewares/auth/index.js')) {
        return path.join(__dirname, 'polyfills/srv/middlewares/auth/index.js');
      }
      return null;
    },
    load(id) {
      if (id === 'virtual:cds-env') return 'export default ' + JSON.stringify(env);
      return null;
    },

    config() {
      const { rolldownVersion } = this?.meta ?? {}
      if (!rolldownVersion) console.warn('[vite-plugin-cds] Warning: rolldown not detected, plugin will not work correctly. Upgrade to vite 8.')
      const match = (...paths) => id => paths.some(p => id.includes(p))
      return {
        optimizeDeps: {
          include: ['@sap/cds', '@sap/cds-compiler'],
          rolldownOptions: { plugins: [capPlugin(env)] }
        },
        worker: {
          rolldownOptions: { output: { keepNames: true } }
        },
        build: {
          chunkSizeWarningLimit: 1500,
          rolldownOptions: {
            output: {
              keepNames: true,
              codeSplitting: { groups: [
                { name: 'cdsc', priority: 5, test: '@sap/cds-compiler/', },
                { name: 'cds', priority: 4, test: match('@sap/cds/', '@cap-js/db-service/', '@cap-js/sqlite/', 'generic-pool/', 'virtual:cds-env', 'vite-plugin-cds/cap/', '__vite-optional-peer-dep:tar:@sap/cds:true', 'js-yaml/'), },
              ]},
            },
            checks: {
              moduleLevelDirective: false
            },
          },
        },
        resolve: {
          alias: [
            { find: 'winston', replacement: noop },
            { find: 'sqlite3', replacement: noop },
            { find: '@sap-cloud-sdk/http-client/package.json', replacement: noop },
            { find: '@sap-cloud-sdk/resilience', replacement: noop },
            { find: '@sap-cloud-sdk/http-client', replacement: noop },
            { find: '@sap-cloud-sdk/core', replacement: noop },
            { find: '@sap-cloud-sdk/connectivity', replacement: noop },

            // old reference
            { find: '@sap/cds/libx/_runtime/cds-services/services/utils/compareJson', replacement: noop },
          ]
        }
      };
    },
  };
}
