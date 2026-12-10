import { defineConfig } from 'vite'
import { rolldown } from 'rolldown'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const npmRoot = dirname(createRequire(import.meta.url).resolve('npm/package.json'))

// Package the CLI for transport. Only the browser executes it.
function npmCli() {
  return {
    name: 'npm-cli',
    resolveId(id) {
      if (id === 'virtual:npm') return '\0npm-cli'
    },
    async load(id) {
      if (id !== '\0npm-cli') return
      const bundle = await rolldown({
        input: join(npmRoot, 'lib/cli.js'),
        platform: 'node',
        external: ['make-fetch-happen', 'browser-extract'],
        plugins: [{
          name: 'resolve-cli-entry',
          transform(code, id) {
            // Keep pacote's manifest resolution and use Web Streams for tarballs.
            if (id === join(npmRoot, 'node_modules/pacote/lib/index.js'))
              return code + "\nmodule.exports.extract = require('browser-extract')"
            // npm resolves aliases before dynamically loading the command module.
            if (id === join(npmRoot, 'lib/npm.js')) {
              return code.replace('return require(`./commands/${command}.js`)', `
                if (command === 'install') return require('./commands/install.js')
                throw new Error('Unsupported npm command ' + command)
              `)
            }
            if (id === join(npmRoot, 'lib/cli.js'))
              return code.replace('require(cliEntry)', "require('./cli/entry.js')") +
                "\nmodule.exports.parseSpec = require('npm-package-arg')"
          },
        }],
      })
      try {
        const { output } = await bundle.generate({ format: 'cjs', codeSplitting: false })
        return `export default function load(require, process, Buffer) {
          const global = globalThis, module = { exports: {} }, __dirname = '/npm/lib'
          ${output[0].code}
          return module.exports
        }`
      } finally {
        await bundle.close()
      }
    },
  }
}

export default defineConfig({
  plugins: [npmCli()],
  worker: { format: 'es', plugins: () => [npmCli()] },
  optimizeDeps: { noDiscovery: true, include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs'] },
  server: { headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
})
