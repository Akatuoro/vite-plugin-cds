import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

const npmRoot = dirname(fileURLToPath(import.meta.resolve('npm/package.json')))

async function packageFiles() {
  const entries = await readdir(npmRoot, { recursive: true, withFileTypes: true })
  const filenames = entries.filter(entry => entry.isFile())
    .map(entry => relative(npmRoot, join(entry.parentPath, entry.name)).split(sep).join('/'))
    // Keep Markdown help topics and runtime sources. The browser does not
    // have a native man viewer, Python toolchain, or source map debugger.
    .filter(file => !/^(?:docs\/output|man|node_modules\/node-gyp\/gyp)\//.test(file) &&
      !/\.(?:map|gif|png|d\.ts)$/.test(file))
  const result = []
  for (let i = 0; i < filenames.length; i += 32) {
    const batch = await Promise.all(filenames.slice(i, i + 32).map(async file =>
      [file, await readFile(join(npmRoot, file), 'utf8')]))
    result.push(...batch)
  }
  return result
}

// Ship one self-contained bootstrap to an opaque-origin sandbox. It cannot
// import the host's modules or read its origin's storage.
function runtimePlugin() {
  let files
  return {
    name: 'sandbox-runtime',
    resolveId(id) {
      if (id === 'virtual:npm') return '\0npm-cli'
      if (id === 'virtual:node-runtime') return '\0node-runtime'
      if (id === 'virtual:sqlite-driver') return '\0sqlite-driver'
    },
    async load(id) {
      if (id === '\0npm-cli') return 'export default ' + JSON.stringify(await (files ??= packageFiles()))
      const sqlite = id === '\0sqlite-driver'
      if (!sqlite && id !== '\0node-runtime') return
      const bundle = await rolldown({
        input: fileURLToPath(new URL(sqlite ? '../libs/sqlite-driver.js' : './process.js', import.meta.url)),
        platform: 'browser',
        resolve: { alias: { events: fileURLToPath(new URL('../polyfills/events.js', import.meta.url)) } },
      })
      try {
        const { output } = await bundle.generate({ format: sqlite ? 'es' : 'iife', codeSplitting: false })
        for (const file of Object.keys(output[0].modules)) {
          if (!file.includes('node_modules') && file.startsWith('/')) this.addWatchFile(file)
        }
        return 'export default ' + JSON.stringify(output[0].code)
      } finally {
        await bundle.close()
      }
    },
  }
}

export const runtimeConfig = {
  publicDir: fileURLToPath(new URL('./public', import.meta.url)),
  plugins: [runtimePlugin()],
  worker: { format: 'es', plugins: () => [runtimePlugin()] },
  optimizeDeps: { noDiscovery: true, include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs'] },
  server: { cors: false, headers: {
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
}
