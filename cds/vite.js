import cds from '@sap/cds';

/**
 * Vite plugin for importing `.cds` files.
 * @returns {import('vite').Plugin} Vite plugin object
 * @example
 * // vite.config.js
 * import { cds } from 'vite-plugin-cds'
 * export default defineConfig({
 *   plugins: [ cds() ],
 * })
 *
 * // index.js
 * import model from './db/schema.cds'
 * const { Books } = model.definitions
 */
export function cdsVite() {
  return {
    name: 'cap-cds',
    enforce: 'pre',
    async transform(_source, id) {
      if (!id.endsWith('.cds')) return;
      // Vite tracks the entry. CAP resolves the other files it imports via "using".
      const model = await cds.load(id);
      for (const file of model.$sources) if (file !== id) this.addWatchFile(file);
      return { code: `export default ${JSON.stringify(model)};`, map: null };
    },
  };
}
