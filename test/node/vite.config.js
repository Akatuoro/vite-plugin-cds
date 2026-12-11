import { sandboxRuntime } from './sandbox-plugin.js'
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
        external: ['make-fetch-happen', 'browser-extract', 'browser-run-script'],
        plugins: [{
          name: 'resolve-cli-entry',
          transform(code, id) {
            // Keep pacote's manifest resolution and use Web Streams for tarballs.
            if (id === join(npmRoot, 'node_modules/pacote/lib/index.js'))
              return code + "\nmodule.exports.extract = require('browser-extract')"
            // Compile npm's stock init template as a function instead of loading
            // and evaluating a template from disk at runtime.
            if (id === join(npmRoot, 'node_modules/init-package-json/lib/default-input.js')) {
              return `module.exports = ({ config, dirname, package: pkg, basename, yes }) => {
                const exports = {}
                ${code.replace(/\bpackage\./g, 'pkg.').replace("fs.readdir('node_modules')", "fs.readdir(path.join(dirname, 'node_modules'))")}
                return exports
              }`
            }
            if (id === join(npmRoot, 'node_modules/init-package-json/lib/init-package-json.js')) {
              return code
                .replace("const promzard = require('promzard')", `const template = require('./default-input.js')
                  const promzard = async (_, context) => {
                    if (!context.yes) throw new Error('Try npm init -y')
                    const data = template(context)
                    for (const [key, value] of Object.entries(data)) {
                      if (typeof value === 'function') data[key] = await value()
                    }
                    return data
                  }`)
                .replace("require.resolve('./default-input.js')", "'/npm/init-template.js'")
                .replace('console.log(`Wrote to ${msg}`)', 'process.stdout.write(`Wrote to ${msg}\\n`)')
            }
            // Preserve npm's script selection and banner, then dispatch to the
            // playground command runner in place of spawning a child process.
            if (id === join(npmRoot, 'node_modules/@npmcli/run-script/lib/run-script-pkg.js')) {
              return code.slice(0, code.indexOf('  const [spawnShell')) + `
                try {
                  return await require('browser-run-script')(cmd, args, path)
                } finally {
                  inputEnd()
                }
              }
              module.exports = runScriptPkg
              `
            }
            // npm resolves aliases before dynamically loading the command module.
            if (id === join(npmRoot, 'lib/npm.js')) {
              return code.replace('return require(`./commands/${command}.js`)', `
                if (command === 'install') return require('./commands/install.js')
                if (command === 'init') return require('./commands/init.js')
                if (command === 'ls') return require('./commands/ls.js')
                if (command === 'root') return require('./commands/root.js')
                if (command === 'uninstall') return require('./commands/uninstall.js')
                if (command === 'run') return require('./commands/run.js')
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
  plugins: [npmCli(), sandboxRuntime()],
  worker: { format: 'es', plugins: () => [npmCli()] },
  optimizeDeps: { noDiscovery: true, include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs'] },
  server: { headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
})
