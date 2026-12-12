import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'

export function resolveExecutable(program, cwd, env) {
  if (!program) return
  const absolute = file => path.isAbsolute(file) ? file : cwd + '/' + file
  const candidates = program.includes('/')
    ? [absolute(program)]
    : env?.PATH?.split(':').map(directory => absolute((directory || '.') + '/' + program)) ?? []

  for (const candidate of candidates) {
    try {
      const file = fs.realpathSync(candidate)
      if (fs.statSync(file).isFile()) {
        fs.accessSync(file, fs.constants.X_OK)
        return file
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(error.code)) throw error
    }
  }
}
