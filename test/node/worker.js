import fs from '../../node/polyfills/fs/index.js'
import path from '../../node/polyfills/path.js'
import { npm } from './npm.js'

const manifest = JSON.stringify({ name: 'playground', version: '1.0.0', private: true }, null, 2)
fs.writeFileSync('/home/package.json', manifest)
postMessage({ files: { 'package.json': manifest } })

function installedFiles() {
  const files = {}
  for (const name of Object.keys(fs.files)) {
    const relative = path.relative('/home', name)
    if (relative === 'package.json' || relative === 'package-lock.json' ||
        relative.startsWith('node_modules/') && !relative.startsWith('node_modules/.')) {
      files[relative] = fs.readFileSync(name, 'utf8')
    }
  }
  return files
}

function resolveId(id, importer) {
  if (path.isAbsolute(id)) return id
  if (id.startsWith('.')) return path.resolve(path.dirname(importer), id)
  // A package can have a private dependency version alongside a hoisted one.
  for (let parent = path.dirname(importer); parent !== '/'; parent = path.dirname(parent)) {
    if (path.basename(parent) === 'node_modules') continue
    const dir = path.join(parent, 'node_modules', id)
    const manifest = path.join(dir, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    return path.join(dir, pkg.module || pkg.main || 'index.js')
  }
  throw Error('Package not installed: ' + id)
}

function memoryPlugin() {
  const effects = new Map()
  function sideEffects(dir) {
    if (dir === '/' || path.basename(dir) === 'node_modules') return
    if (!effects.has(dir)) {
      const file = path.join(dir, 'package.json')
      const value = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, 'utf8')).sideEffects
        : sideEffects(path.dirname(dir))
      effects.set(dir, value)
    }
    return effects.get(dir)
  }

  return {
    name: 'memory',
    resolveId,
    load(id) {
      const code = fs.readFileSync(id, 'utf8')
      // Only a package-wide opt-out lets us discard arbitrary modules.
      return sideEffects(path.dirname(id)) === false ? { code, moduleSideEffects: false } : code
    },
  }
}

async function bundle() {
  const { rolldown } = await import('@rolldown/browser')
  const build = await rolldown({
    input: '/home/index.js',
    plugins: [memoryPlugin()],
  })
  try {
    const { output } = await build.generate({ format: 'es' })
    const { code, moduleIds } = output[0]
    return { code, modules: moduleIds.length }
  } finally {
    await build.close()
  }
}

self.onmessage = async ({ data: { command, source } }) => {
  try {
    fs.writeFileSync('/home/index.js', source)
    if (command === 'rolldown index.js') {
      const { code, modules } = await bundle()
      fs.writeFileSync('/home/bundle.js', code)
      const text = `Built bundle.js · ${new Blob([code]).size} bytes · ${modules} module${modules === 1 ? '' : 's'}`
      postMessage({ text, files: { 'bundle.js': code } })
    } else if (/^npm\s+(i|install)(\s|$)/.test(command)) {
      const result = await npm(command.split(/\s+/).slice(1))
      if (!result.failed) result.files = installedFiles()
      postMessage(result)
    } else if (['npm --version', 'npm -v'].includes(command)) {
      postMessage(await npm(command.split(' ').slice(1)))
    } else {
      throw Error('Try npm --version, npm i or rolldown index.js')
    }
  } catch (error) {
    postMessage({ text: error.message, failed: true })
  }
}
