import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

// Keep npm's lazy command dispatch, but make every require visible to Rolldown.
function npmPlugin(npmRoot) {
  const commands = readdirSync(npmRoot + '/lib/commands').filter(f => f.endsWith('.js'))
    .map(f => `'${f.slice(0, -3)}': () => require('./commands/${f}')`)
  return {
    name: 'npm-cli',
    transform(code, id) {
      switch (id.slice(npmRoot.length).replaceAll('\\', '/')) {
        case '/bin/npm-cli.js':
          return "module.exports = process.argv[1].endsWith('/npx') ? require('./npx-cli.js') : require('../lib/cli.js')(process)"
        case '/bin/npx-cli.js':
          return code.replace('cli(process)', 'module.exports = cli(process)')
        // Legacy sloppy-mode syntax is invalid inside the generated ES module.
        case '/lib/commands/config.js':
          return code.replace(/\bprotected(?= = \[|\.includes|\) \{)/g, 'protectedKeys')
        case '/node_modules/qrcode-terminal/lib/main.js':
          return code.replaceAll('\\033', '\\x1b')
        case '/lib/cli.js':
          return code.replace('require(cliEntry)', "require('./cli/entry.js')")
        case '/lib/npm.js':
          return code.replace('require(`./commands/${command}.js`)', `({${commands}})[command]()`)
        case '/lib/utils/display.js':
          return code.replace("import('chalk')", 'modules.chalk').replace("import('supports-color')", 'modules.color')
        case '/node_modules/@npmcli/config/lib/index.js':
          return code.replace("require(join(this.npmPath, 'package.json'))", "require('../../../../package.json')")
        case '/node_modules/pacote/lib/index.js':
          return code + '\nmodule.exports.extract = modules.extract'
        case '/node_modules/init-package-json/lib/init-package-json.js':
          return code.replace("require('promzard')", "require('./default-input.js')")
        case '/node_modules/init-package-json/lib/default-input.js':
          return `module.exports = async (_, { yes, config, dirname, basename, package: pkg }) => {
            if (!yes) throw Error('Try npm init -y')
            const exports = {}
            ${code.replace(/\bpackage\./g, 'pkg.').replace("fs.readdir('node_modules')", "fs.readdir(path.join(dirname, 'node_modules'))")}
            for (const key of Object.keys(exports)) if (typeof exports[key] === 'function') exports[key] = await exports[key]()
            return exports
          }`
      }
    },
  }
}

const local = file => fileURLToPath(new URL(file, import.meta.url))

function packageEntries(packages, root) {
  const files = new Map(), trusted = new Map()
  const host = createRequire(join(root, 'package.json'))
  for (const spec of packages) {
    const { name, trusted: allow } = typeof spec === 'string' ? { name: spec } : spec
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error('Expected a package name: ' + name)
    const manifest = host.resolve.paths(name)?.map(dir => join(dir, name, 'package.json')).find(existsSync)
    if (!manifest) throw Error('Install the bundled package in the Vite project: ' + name)
    const { version, bin, main, exports } = JSON.parse(readFileSync(manifest, 'utf8'))
    const dir = dirname(manifest)
    const npm = name === 'npm'
    if (npm && allow === false) throw Error('The npm adapter requires trusted execution')
    const base = '/opt/node_modules/' + name
    if (!npm && (main || exports || !bin || existsSync(join(dir, 'index.js')))) {
      files.set(base + '/index.cjs', { input: name })
      files.set(base + '/package.json', JSON.stringify({ name, version, main: 'index.cjs' }))
    }
    const bins = typeof bin === 'string' ? { [name.split('/').pop()]: bin } : bin
    for (const [command, file] of Object.entries(bins ?? {})) {
      if (!/^[\w-][\w.-]*$/.test(command)) throw Error('Invalid bin: ' + command)
      if (trusted.has(command) || files.has('/opt/bin/' + command)) throw Error('Duplicate bundled command: ' + command)
      if (npm || allow === true) trusted.set(command, { input: resolve(dir, npm ? bin.npm : file), npm: npm && dir })
      else files.set('/opt/bin/' + command, { input: resolve(dir, file) })
    }
  }
  return { files, trusted, root }
}

function runtimePlugin(packages) {
  let entries
  return {
    name: 'sandbox-runtime',
    configResolved(config) { entries = packageEntries(packages, config.root) },
    resolveId(id) {
      if (id === 'virtual:adapter') return local('./bundle/npm-adapter.js')
      if (id === 'virtual:trusted') return local('./trusted.js')
      if (id.startsWith('virtual:bin/') || ['virtual:packages', 'virtual:package-files', 'virtual:node-runtime', 'virtual:sqlite-driver'].includes(id)) return '\0' + id
    },
    async load(id) {
      const { files, trusted, root } = entries
      if (id === '\0virtual:packages') {
        const loaders = Array.from(trusted, ([bin, { npm }]) =>
          `'/usr/local/bin/${bin}': () => import('virtual:bin/${npm ? 'npm' : bin}.js')`)
        return `export const trusted = { ${loaders} }
          export const loadQuery = ${trusted.get('npm')?.npm ? "trusted['/usr/local/bin/npm']" : 'null'}
          export const loadFiles = ${files.size ? "() => import('virtual:package-files')" : 'null'}`
      }
      if (id === '\0virtual:package-files') {
        const data = {}
        for (const [path, file] of files) {
          data[path] = file.input ? (await bundle({ input: file.input, cwd: root }, 'cjs', true)).code : file
        }
        return 'export default ' + JSON.stringify(data)
      }
      if (id.startsWith('\0virtual:bin/')) {
        const { input, npm } = trusted.get(id.slice('\0virtual:bin/'.length, -3))
        const adapter = npm && { external: ['make-fetch-happen'], plugins: [npmPlugin(npm)] }
        const { code } = await bundle({ input, cwd: root, ...adapter }, 'cjs')
        // Each call gets its own CommonJS cache, even when the bundle is warm.
        return `import { runTrusted } from 'virtual:trusted'
          ${npm ? "import { configure, query as ask } from 'virtual:adapter'; export const query = (...args) => ask(run, ...args)" : ''}
          export const run = (...args) => runTrusted(cli, ...args)
          function cli(modules, console, setTimeout, runScript) {
            const { process, buffer: { Buffer } } = modules, global = globalThis, module = { exports: {} }
            const __filename = ${npm ? "'/usr/local/lib/node_modules/npm/lib/cli.js'" : 'process.argv[1]'}
            const __dirname = modules.path.dirname(__filename)
            const require = id => modules[id.replace(/^node:/, '')]
            ${npm ? 'configure(modules, require, runScript)' : ''}
            ${code.replace(/^#!.*/, '')}
            return module.exports
          }`
      }
      const sqlite = id === '\0virtual:sqlite-driver'
      if (!sqlite && id !== '\0virtual:node-runtime') return
      const chunk = await bundle({
        input: local(sqlite ? '../libs/sqlite-driver.js' : './process.js'), platform: 'browser',
        resolve: { alias: { events: local('../polyfills/events.js') } },
      }, sqlite ? 'es' : 'iife')
      for (const file of chunk.moduleIds) {
        if (!file.includes('node_modules') && file.startsWith('/')) this.addWatchFile(file)
      }
      return 'export default ' + JSON.stringify(chunk.code)
    },
  }
}

async function bundle(options, format, minify = false) {
  const { output } = await build({ platform: 'node', ...options, write: false, output: { format, minify, codeSplitting: false } })
  return output[0]
}

export function createRuntimeConfig({ packages = ['npm'] } = {}) {
  return {
    publicDir: local('./public'),
    plugins: [runtimePlugin(packages)],
    worker: { format: 'es', plugins: () => [runtimePlugin(packages)] },
    optimizeDeps: { noDiscovery: true, include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs'] },
    server: { cors: false, headers: {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    } },
  }
}

export const runtimeConfig = createRuntimeConfig()
