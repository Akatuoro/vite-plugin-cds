import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { resolveId } from '../resolve.js'
import { signal } from './interrupt.js'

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
      if (id.endsWith('.css')) {
        return {
          moduleType: 'js', moduleSideEffects: true,
          code: `const style = document.createElement('style'); style.textContent = ${JSON.stringify(code)}; document.head.append(style)`,
        }
      }
      // Only a package-wide opt-out lets us discard arbitrary modules.
      return sideEffects(path.dirname(id)) === false ? { code, moduleSideEffects: false } : code
    },
  }
}

async function bundle(entry) {
  const { build } = await import('@rolldown/browser')
  const { output } = await build({
    write: false, output: { format: 'es', codeSplitting: false },
    input: entry,
    transform: {
      jsx: 'react-jsx',
      define: { 'process.env.NODE_ENV': '"production"' },
    },
    plugins: [memoryPlugin()],
  })
  return output[0]
}

export async function buildPreview(args, cwd) {
  const [input, flag, output = 'bundle.js'] = args
  if (!input || !(args.length === 1 || (args.length === 3 && ['-o', '--file'].includes(flag)))) {
    throw Error('Usage: rolldown <entry> [-o <output>]')
  }
  const target = path.resolve(cwd, output)
  const entry = path.resolve(cwd, input)
  if (entry === target) throw Error('Choose a different output file from the entry')
  const { code, moduleIds: { length: modules } } = await bundle(entry)
  signal.throwIfAborted()
  fs.writeFileSync(target, code)
  const stats = { bytes: new Blob([code]).size, modules }
  const text = `Built ${output} · ${stats.bytes} bytes · ${modules} module${modules === 1 ? '' : 's'}\n`
  return { text, preview: code, stats }
}
