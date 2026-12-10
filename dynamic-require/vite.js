import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { generateRegistry, registries, registryId, virtualPath } from './registry.js'
import { transformRequires } from './transform.js'

const registryFile = fileURLToPath(new URL('./registry.cjs', import.meta.url)).replaceAll('\\', '/')
const scopeId = index => registryId + '?scope=' + index

/**
 * @param {{ target: string | string[] | Record<string,string>, isolated?: boolean }} options
 * @returns {import('vite').Plugin}
 */
export function dynamicRequire({ target, isolated = false }) {
  const config = { target, isolated }
  let scopes
  let dev = false

  function hooks(optimizer) {
    return {
      name: 'dynamic-require',
      enforce: 'pre',
      resolveId(id) {
        if (scopes && id.startsWith(registryId + '?scope=')) return registryFile + id.slice(registryId.length)
      },
      load(id) {
        if (!scopes) return
        // Vite serves app source as ESM. Prebundle one entry that exposes
        // the same per-scope loaders used by optimized CommonJS dependencies.
        if (id === registryFile) {
          const loaders = scopes.map((_, i) => `require(${JSON.stringify(scopeId(i))})`)
          return `module.exports = [${loaders.join(',')}]`
        }
        if (id.startsWith(registryFile + '?scope=')) {
          return generateRegistry(scopes[Number(id.split('=')[1])])
        }
      },
      transform(code, id, options) {
        if (!scopes || options?.ssr || id.startsWith('\0')) return
        const file = id.split('?', 1)[0]
        if (file === registryFile || !/\.[cm]?js$/.test(file) || !/\b(require|module|__dirname|__filename)\b/.test(code)) return
        const index = scopes.findIndex((scope, i) => i && file.startsWith(scope.root.replaceAll('\\', '/') + '/'))
        if (index < 0 && !scopes[0].entries.size) return
        const scope = Math.max(0, index)
        const filename = virtualPath(file, scopes[scope].root)
        const ast = this.parse(code)
        return transformRequires(code, ast, filename, scopeId(scope), dev && !optimizer ? scope : undefined)
      },
    }
  }
  return {
    ...hooks(false),
    api: { dynamicRequire: config },
    config(_, { command }) {
      dev = command === 'serve'
      return { optimizeDeps: { include: [registryId], rolldownOptions: { plugins: [hooks(true)] } } }
    },
    configResolved({ plugins, root }) {
      // Only one instance transforms each file, even when plugins contribute targets.
      const all = plugins.map(p => p.api?.dynamicRequire).filter(Boolean)
      if (all[0] === config) scopes = registries(all, realpathSync(root))
    },
  }
}
