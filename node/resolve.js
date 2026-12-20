import fs from './polyfills/fs/index.js'
import path from './polyfills/path.js'

// Select exact package exports using the package author's condition order.
function exportTarget(value, conditions) {
  if (typeof value === 'string' || value === null) return value
  for (const [key, branch] of Object.entries(value ?? {})) {
    if (Array.isArray(value) || conditions.includes(key)) {
      const match = exportTarget(branch, conditions)
      if (match !== undefined) return match
    }
  }
}

function resolveFile(file) {
  for (const candidate of [file, file + '.js', file + '.jsx', file + '.json']) {
    if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate
  }
  const manifest = path.join(file, 'package.json')
  if (fs.existsSync(manifest)) {
    const { main } = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (main && path.resolve(file, main) !== file) return resolveFile(path.resolve(file, main))
  }
  for (const name of ['index.js', 'index.json']) {
    const index = path.join(file, name)
    if (fs.statSync(index, { throwIfNoEntry: false })?.isFile()) return index
  }
  throw Error('File not found: ' + file)
}

// A globally launched CLI can supply its bundled dependencies to the project.
// Do not expose private dependencies of unrelated global packages.
export function runtimeModulePaths(entry) {
  const root = '/usr/local/lib/node_modules'
  if (!entry.startsWith(root + '/')) return [root]
  const parts = entry.slice(root.length + 1).split('/')
  const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/')
  return [path.join(root, name, 'node_modules'), root]
}

function* modulePaths(paths, fallback) {
  for (const directory of paths) {
    for (let parent = directory; parent !== '/'; parent = path.dirname(parent)) {
      if (path.basename(parent) !== 'node_modules') yield path.join(parent, 'node_modules')
    }
  }
  yield* fallback
}

export function resolveId(id, importer, { kind, platform = 'browser', paths, fallback = [] } = {}) {
  if (path.isAbsolute(id)) return resolveFile(id)
  if (id.startsWith('.')) return resolveFile(path.resolve(path.dirname(importer), id))

  const mode = kind === 'require-call' ? 'require' : 'import'
  if (id.startsWith('#')) {
    for (let dir = path.dirname(importer); dir !== '/'; dir = path.dirname(dir)) {
      const file = path.join(dir, 'package.json')
      if (!fs.existsSync(file)) continue
      const { imports } = JSON.parse(fs.readFileSync(file, 'utf8'))
      const target = exportTarget(imports?.[id], [platform, 'production', mode, 'default'])
      if (target?.startsWith('./') && path.resolve(dir, target).startsWith(dir + '/')) return resolveFile(path.join(dir, target))
      break
    }
    throw Error('Package import not defined: ' + id)
  }
  const parts = id.split('/')
  const name = parts.splice(0, id.startsWith('@') ? 2 : 1).join('/')
  const subpath = parts.length ? './' + parts.join('/') : '.'
  // Look for a private copy before falling back to a hoisted dependency.
  for (const root of modulePaths(paths ?? [path.dirname(importer)], fallback)) {
    const dir = path.join(root, name)
    const manifest = path.join(dir, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (pkg.exports != null) {
      const map = pkg.exports
      const hasSubpaths = typeof map === 'object' && Object.keys(map).some(key => key.startsWith('.'))
      const target = hasSubpaths ? map[subpath] : subpath === '.' ? map : undefined
      const entry = exportTarget(target, [platform, 'production', mode, 'default'])
      if (!entry?.startsWith('./') || !path.resolve(dir, entry).startsWith(dir + '/')) {
        throw Error(`Package ${name} does not export ${subpath}`)
      }
      return resolveFile(path.join(dir, entry))
    }
    const main = platform === 'node' ? pkg.main : pkg.module || pkg.main
    const entry = subpath === '.' ? main || '' : subpath
    return resolveFile(path.join(dir, entry))
  }
  throw Error('Package not installed: ' + name)
}
