import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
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
          return "module.exports = npx ? require('./npx-cli.js') : require('../lib/cli.js')(process)"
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

// Ship third-party code as data. Only the sandbox evaluates it.
async function packageFiles(names, root) {
  const host = createRequire(join(root, 'package.json'))
  const files = {}
  async function bundle(path, input) {
    if (Object.hasOwn(files, path)) throw Error('Duplicate bundled command: ' + path)
    const build = await rolldown({ input, cwd: root, platform: 'node' })
    try {
      const { output } = await build.generate({ format: 'cjs', codeSplitting: false, minify: true })
      files[path] = output[0].code
    } finally {
      await build.close()
    }
  }
  for (const name of names) {
    const manifest = host.resolve.paths(name)?.map(dir => join(dir, name, 'package.json')).find(existsSync)
    if (!manifest) throw Error('Install the bundled package in the Vite project: ' + name)
    const { version, bin, main, exports } = JSON.parse(readFileSync(manifest, 'utf8'))
    const dir = dirname(manifest)
    const base = '/opt/node_modules/' + name
    const bins = typeof bin === 'string' ? { [name.split('/').pop()]: bin } : bin
    if (main || exports || !bin || existsSync(join(dir, 'index.js'))) {
      await bundle(base + '/index.cjs', name)
      files[base + '/package.json'] = JSON.stringify({ name, version, main: 'index.cjs' })
    }
    for (const [command, file] of Object.entries(bins ?? {})) {
      if (!/^[\w.-]+$/.test(command) || command === '.' || command === '..') throw Error('Invalid bin: ' + command)
      await bundle('/opt/bin/' + command, resolve(dir, file))
    }
  }
  return files
}

function runtimePlugin(packages) {
  const extras = packages.filter(name => name !== 'npm')
  let root
  return {
    name: 'sandbox-runtime',
    configResolved(config) { root = config.root },
    resolveId(id) {
      if (id === 'virtual:packages' || id === 'virtual:package-files') return '\0' + id
      if (id === 'virtual:npm-runner') return fileURLToPath(new URL('./npm.js', import.meta.url))
      if (id === 'virtual:npm') return '\0npm-cli'
      if (id === 'virtual:node-runtime') return '\0node-runtime'
      if (id === 'virtual:sqlite-driver') return '\0sqlite-driver'
    },
    async load(id) {
      if (id === '\0virtual:packages') return `
        export const loadNpm = ${packages.includes('npm') ? "() => import('virtual:npm-runner')" : 'null'}
        export const loadFiles = ${extras.length ? "() => import('virtual:package-files')" : 'null'}`
      if (id === '\0virtual:package-files') return 'export default ' + JSON.stringify(await packageFiles(extras, root))
      const npm = id === '\0npm-cli'
      const sqlite = id === '\0sqlite-driver'
      if (!npm && !sqlite && id !== '\0node-runtime') return
      const npmRoot = npm && dirname(createRequire(join(root, 'package.json')).resolve('npm/package.json'))
      const bundle = await rolldown(npm ? {
        input: npmRoot + '/bin/npm-cli.js', platform: 'node', external: ['make-fetch-happen'], plugins: [npmPlugin(npmRoot)],
      } : {
        input: fileURLToPath(new URL(sqlite ? '../libs/sqlite-driver.js' : './process.js', import.meta.url)),
        platform: 'browser',
        resolve: { alias: { events: fileURLToPath(new URL('../polyfills/events.js', import.meta.url)) } },
      })
      try {
        const { output } = await bundle.generate({ format: npm ? 'cjs' : sqlite ? 'es' : 'iife', codeSplitting: false })
        // Recreate the CommonJS cache and CLI globals per invocation.
        if (npm) return `export default function (modules, console, setTimeout, npx) {
          const { process, buffer: { Buffer } } = modules, global = globalThis, module = { exports: {} }
          const __dirname = '/usr/local/lib/node_modules/npm/lib', __filename = __dirname + '/cli.js'
          const require = id => modules[id.replace(/^node:/, '')]
          require.resolve = id => id === './npm-cli.js' ? '/usr/local/bin/npm' : modules.path.resolve(__dirname, '../node_modules', id)
          ${output[0].code}
          return module.exports
        }`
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

export function createRuntimeConfig({ packages = ['npm'] } = {}) {
  for (const name of packages) {
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error('Expected a package name: ' + name)
  }
  return {
    publicDir: fileURLToPath(new URL('./public', import.meta.url)),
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
