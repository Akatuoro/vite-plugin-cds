// Bundle project imports against the virtual filesystem. Keep Node builtins
// and Vite external so plugins use the running server's own API objects.
export async function loadConfig(root, fs, vite) {
  const input = ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts']
    .map(ext => root + '/vite.config.' + ext).find(file => fs.existsSync(file))
  if (!input) return {}
  const { build } = await import('rolldown')
  const internal = await import('vite/internal')
  const { output } = await build({
    input, platform: 'node', write: false, tsconfig: false,
    external: ['vite', 'vite/internal'],
    transform: { define: { 'import.meta.url': '__configURL', __dirname: '__configDir', __filename: '__configFile' } },
    plugins: [{
      name: 'config-locations',
      transform(code, id) {
        if (!/\.[cm]?[jt]s$/.test(id)) return
        const url = new URL(id, 'file:///').href
        return 'const __configURL = ' + JSON.stringify(url) +
          ', __configFile = ' + JSON.stringify(id) + ', __configDir = ' + JSON.stringify(id.slice(0, id.lastIndexOf('/'))) + ';' + code
      },
    }],
    output: { format: 'cjs', codeSplitting: false, exports: 'auto' },
  })
  const module = { exports: {} }
  const require = id => id === 'vite' ? vite : id === 'vite/internal' ? internal : globalThis.require(id)
  Function('module', 'exports', 'require', output[0].code)(module, module.exports, require)
  const config = module.exports.default ?? module.exports
  return typeof config === 'function'
    ? config({ command: 'serve', mode: 'development', isSsrBuild: false, isPreview: false })
    : config
}
