import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createFilter } from 'vite'

export const registryId = 'vite-plugin-cds/dynamic-require/registry.cjs'

const isDynamicPattern = part => /[*?{\[]|[+@!]\(/.test(part)

function* files(root, matches, dir = '') {
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const file = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) yield* files(root, matches, file)
    else if (entry.isFile() && matches(file)) yield file
  }
}

// Package metadata need not be exported. Look up the package directory from
// the Vite project, including hoisted dependencies and workspace symlinks.
function globRoot(pattern, project) {
  const parts = pattern.split('/')
  const wildcard = parts.findIndex(part => isDynamicPattern(part))
  const prefix = parts.slice(0, wildcard)
  const packageGlob = prefix.length && !pattern.startsWith('.') && !path.isAbsolute(pattern)
  let root = project
  if (packageGlob) {
    const name = prefix.splice(0, pattern.startsWith('@') ? 2 : 1).join('/')
    const lookup = createRequire(path.join(project, 'index.js')).resolve.paths(name)
    root = lookup?.map(dir => path.join(dir, name)).find(existsSync)
    if (!root) throw new Error(`Cannot resolve package "${name}" for dynamic require target "${pattern}". Use ./ for local globs.`)
  }
  return {
    root: realpathSync(path.resolve(root, prefix.join('/') || (pattern.startsWith('/') ? '/' : '.'))),
    pattern: parts.slice(wildcard).join('/'),
    packagePrefix: packageGlob ? parts.slice(0, wildcard).join('/') : undefined,
  }
}

export function virtualPath(file, root) {
  const relative = path.relative(root, file).split(path.sep).join('/')
  if (!relative.startsWith('../')) return '/' + relative
  const posix = file.replaceAll('\\', '/')
  const index = posix.lastIndexOf('/node_modules/')
  return index < 0 ? path.posix.resolve('/', relative) : posix.slice(index)
}

export function registries(options, project) {
  const shared = { root: project, entries: new Map() }
  const scopes = new Map()
  for (const { target, isolated } of options) {
    const targets = typeof target === 'string' ? [target] : target
    if (!targets || typeof targets !== 'object') throw new TypeError('Expected a dynamic require target')
    const pairs = Array.isArray(targets) ? targets.map(id => [id, id]) : Object.entries(targets)
    for (const [id, source] of pairs) {
      if (!id || !source || typeof id !== 'string' || typeof source !== 'string')
        throw new TypeError('Dynamic require targets must be non-empty module IDs')
      const glob = Array.isArray(targets) && isDynamicPattern(id)
      if (isolated && !glob) throw new TypeError('Isolated dynamic require targets must be globs')
      if (glob) {
        const { root, pattern, packagePrefix } = globRoot(id, project)
        if (isolated && !scopes.has(root)) scopes.set(root, { root, entries: new Map() })
        const scope = isolated ? scopes.get(root) : shared
        const matches = createFilter(pattern, null, { resolve: false })
        for (const match of [...files(root, matches)].sort()) {
          const file = path.join(root, match)
          scope.entries.set(virtualPath(file, scope.root), file)
          if (packagePrefix && !isolated) shared.entries.set(packagePrefix + '/' + match, file)
        }
      } else {
        const file = source.startsWith('.') ? path.resolve(project, source) : source
        const key = Array.isArray(targets) && path.isAbsolute(id) ? virtualPath(id, project)
          : id.startsWith('.') ? path.posix.resolve('/', id) : id
        shared.entries.set(key, file)
        if (!/^[./]/.test(id)) shared.entries.set('/node_modules/' + id, file)
      }
    }
  }
  // The most specific isolated directory wins, regardless of plugin order.
  return [shared, ...[...scopes.values()].sort((a, b) => b.root.length - a.root.length)]
}

export function generateRegistry({ entries }) {
  const lines = Array.from(entries, ([id, file]) =>
    `[${JSON.stringify(id)}, () => require(${JSON.stringify(file)})]`)
  return `module.exports = require('./runtime.cjs')(new Map([\n${lines.join(',\n')}\n]))`
}
