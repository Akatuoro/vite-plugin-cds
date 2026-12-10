// The bundler owns module evaluation and caching. The registry only resolves
// names to the literal require() thunks generated for this bundle.
function normalize(id) {
  const parts = []
  for (const part of id.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return '/' + parts.join('/')
}

const suffixes = ['', '.js', '.cjs', '.json', '/index.js', '/index.cjs', '/index.json']

module.exports = function registry(loaders) {
  return function createRequire(filename) {
    const dir = filename.slice(0, filename.lastIndexOf('/'))
    function resolve(id) {
      const file = id.startsWith('.') ? normalize(dir + '/' + id)
        : id.startsWith('/') ? normalize(id) : id
      for (const suffix of suffixes) {
        if (loaders.has(file + suffix)) return file + suffix
      }
      if (globalThis.fs?.existsSync(file)) return file
      const error = new Error(`Cannot find module '${id}' from '${filename}'`)
      error.code = 'MODULE_NOT_FOUND'
      throw error
    }
    function load(id) {
      const file = resolve(id)
      const loader = loaders.get(file)
      return loader ? loader() : globalThis.fs.readFileSync(file)
    }
    load.resolve = resolve
    return load
  }
}
