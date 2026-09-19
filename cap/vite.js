import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import { insertFileDir, preloadModules, resolve, cdsEnv } from './helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const noop = path.join(__dirname, '../node/shims/noop.js');

const ccds = path.dirname(resolve('@sap/cds'));

const isPathInside = (p, dir) => {
  if (!dir) return false;
  const relative = path.relative(dir, p);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const rewriteRolldownReservedClassNames = (code) => {
  // oxc (used by rolldown in Vite 8) rejects some identifier names in class declarations
  return code
    // class declarations: keep the identifier binding, drop the class name.
    .replace(/^(\s*)class\s+(any|string|boolean|number)\b([^\{]*)\{/gm, '$1const $2 = class$3{ static get name() { return "$2" };')
    // class expressions: `const X = class any {}` -> anonymous class expression.
    .replace(/=(\s*)class\s+(any|string|boolean|number)\b([^\{]*)\{/g, '=$1class$3{ static get name() { return "$2" };');
};

const toCommonJS = `
export var __toCommonJS = (mod) =>
  __hasOwnProp.call(mod, \'module.exports\')
    ? mod[\'module.exports\']
    : __copyProps(__defProp(mod.default ?? {}, \'__esModule\', { value: true }), mod);
`;

/**
 * Vite plugin for importing `@sap/cds` and related packages.
 * @returns {import('vite').Plugin} Vite plugin object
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
export function capVite() {
  return {
    name: 'cap',
    enforce: 'pre',

    async transform(code, id) {
      // === modify vite / rolldown code for commonJS compat ===
      if (id.includes('rolldown/runtime.js')) {
        code = code.replace('export var __toCommonJS', toCommonJS + 'var __toCommonJSOld')
        return { code }
      }
      // ======

      if (id.includes('/@sap/cds/lib/index.js')) {
        code = code.replace(
          /get test\(\) \{ return super\.test = require\('.*?cds-test\.js'\) \}/,
          'get test() { return super.test = {} }',
        );
      }
      if (id.includes('/@sap/cds/lib/srv/middlewares/trace.js')) {
        code = code.replaceAll(/_instrument_.*\([^\)]+\);/g, '');
      }
      if (id.includes('/@sap/cds/lib/utils/cds-utils.js')) {
        // vite complains about not being able to analyze these dynamic import statements
        // => turn off esm compatibility since we handle that anyways while bundling
        code = code.replaceAll(/\bimport\s*\(/g, 'require(')
      }
      if (id.includes('lib/i18n/index.js')) {
        code = code.replaceAll('super', 'this');
        return { code, map: null };
      }
      if (id.includes('/@sap/cds-compiler/')) {
        if (code.includes('lazyload(')) {
          // Replace lazyload('pkg') with require('pkg') for string literals only
          code = code
            .replace(/\blazyload\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g, 'require($1$2$1)');

          return { code, map: null };
        }
      }
      if (id.includes('/@sap/cds/lib/test/cds-test.js')) {
        return { code: `module.exports = require ('@cap-js/cds-test')` };
      }

      if (id.includes('SQLiteService.js')) {
        // init driver early, avoiding dynamic require later on
        code = code.replace(/let sqlite.*/g, "let sqlite = require('better-sqlite3').default ?? require('better-sqlite3')");
        return { code };
      }

      if (isPathInside(id, ccds)) {
        code = rewriteRolldownReservedClassNames(code);

        code = `require("${resolve(__dirname + '/shims/preload-modules.js')}")\n` +
          `require("${resolve(__dirname + '/shims/load-cds-env.js')}")\n` +
          code;

        code = insertFileDir(code, id);

        // Fix cjs / esm interop
        code = code.replace("Object.assign (exports,require('fs'))", "require('fs').default ?? require('fs')");

        return { code, map: null };
      }
    },


    resolveId(id, importer) {
      if (id === 'virtual:cds-env') return id;
      if (id.includes('cds-test')) {
        const resolved = resolve(id, importer);
        if (
          resolved === path.join(ccds, 'lib/test/cds-test.js') ||
          resolved === path.join(ccds, 'lib/test/cds-test')
        ) {
          return noop;
        }
      }
      if (id.includes('auth')) {
        const resolved = resolve(id, importer);
        if ( resolved === path.join(ccds, 'srv/middlewares/auth/index.js') ||
             resolved === path.join(ccds, 'srv/middlewares/auth')) {
          return path.join(__dirname, 'polyfills/srv/middlewares/auth/index.js');
        }
      }
      return null;
    },
    load(id) {
      if (id === 'virtual:cds-env') {
        // always use dev environment
        const env = cdsEnv();
        return 'export default ' + JSON.stringify(env);
      };

      if (id === path.join(__dirname, 'shims/preload-modules.js')) {
        const code = fs.readFileSync(id, 'utf8');
        return preloadModules(code, id);
      }
      return null;
    },

    config(config) {
      const match = (...paths) => id => paths.some(p => id.includes(p))
      return {
        optimizeDeps: {
          include: ['@sap/cds', '@sap/cds-compiler'],
          rolldownOptions: { plugins: [capVite()] }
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
          },
        },
        resolve: {
          alias: [
            { find: '@cap-js/cds-test', replacement: noop },
            { find: 'winston', replacement: noop },
            { find: 'sqlite3', replacement: noop },
            { find: '@sap-cloud-sdk/http-client/package.json', replacement: noop },
            { find: '@sap-cloud-sdk/resilience', replacement: noop },
            { find: '@sap-cloud-sdk/http-client', replacement: noop },
            { find: '@sap-cloud-sdk/core', replacement: noop },
            { find: '@sap-cloud-sdk/connectivity', replacement: noop },
            { find: '@sap/cds/lib/test/cds-test', replacement: noop },
            { find: '@sap/cds/lib/test/cds-test.js', replacement: noop },

            { find: '@sap/cds-compiler/lib/base/lazyload.js', replacement: noop },
            // old reference
            { find: '@sap/cds/libx/_runtime/cds-services/services/utils/compareJson', replacement: noop },
          ]
        }
      };
    },
  };
}
