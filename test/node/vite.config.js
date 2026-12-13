import { sandboxRuntime } from './sandbox-plugin.js'
import { defineConfig } from 'vite'
import { createRequire } from 'node:module'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

const npmRoot = dirname(createRequire(import.meta.url).resolve('npm/package.json'))

function npmCli() {
  let files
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

  return {
    name: 'npm-cli',
    resolveId(id) {
      if (id === 'virtual:npm') return '\0npm-cli'
    },
    async load(id) {
      if (id !== '\0npm-cli') return
      // Store published files as data. The browser resolves and loads the
      // CommonJS modules from its virtual filesystem.
      return 'export default ' + JSON.stringify(await (files ??= packageFiles()))
    },
  }
}

export default defineConfig({
  plugins: [npmCli(), sandboxRuntime()],
  worker: { format: 'es', plugins: () => [npmCli()] },
  optimizeDeps: { noDiscovery: true, include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs'] },
  server: { cors: false, headers: {
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Content-Security-Policy': "frame-ancestors http://playground.localhost:*",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
})
