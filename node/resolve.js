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
  const index = path.join(file, 'index.js')
  if (fs.statSync(index, { throwIfNoEntry: false })?.isFile()) return index
  throw Error('File not found: ' + file)
}

export function resolveId(id, importer, { kind, platform = 'browser' } = {}) {
  if (path.isAbsolute(id)) return resolveFile(id)
  if (id.startsWith('.')) return resolveFile(path.resolve(path.dirname(importer), id))

  const parts = id.split('/')
  const name = parts.splice(0, id.startsWith('@') ? 2 : 1).join('/')
  const subpath = parts.length ? './' + parts.join('/') : '.'
  // Look for a private copy before falling back to a hoisted dependency.
  for (let parent = path.dirname(importer); parent !== '/'; parent = path.dirname(parent)) {
    if (path.basename(parent) === 'node_modules') continue
    const dir = path.join(parent, 'node_modules', name)
    const manifest = path.join(dir, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (pkg.exports != null) {
      const map = pkg.exports
      const hasSubpaths = typeof map === 'object' && Object.keys(map).some(key => key.startsWith('.'))
      const target = hasSubpaths ? map[subpath] : subpath === '.' ? map : undefined
      const mode = kind === 'require-call' ? 'require' : 'import'
      const entry = exportTarget(target, [platform, 'production', mode, 'default'])
      if (!entry?.startsWith('./') || !path.resolve(dir, entry).startsWith(dir + '/')) {
        throw Error(`Package ${name} does not export ${subpath}`)
      }
      return resolveFile(path.join(dir, entry))
    }
    const main = platform === 'node' ? pkg.main : pkg.module || pkg.main
    const entry = subpath === '.' ? main || 'index.js' : subpath
    return resolveFile(path.join(dir, entry))
  }
  throw Error('Package not installed: ' + name)
}
