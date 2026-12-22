import { homeDirectory, projectRoot } from './project-paths.js'

// The runner owns these trees or creates them separately in each process.
const reserved = new Set(['bin', 'opt', homeDirectory.slice(1), projectRoot.slice(1), 'usr', 'tmp'])

function parts(name) {
  const segments = name.split('/')
  if (segments.some(part => !part || part === '.' || part === '..' || /[\\\0]/.test(part))) {
    throw TypeError('Invalid mount path: ' + name)
  }
  return segments
}

function entries(value) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw TypeError('Expected a mount object')
  }
  return Object.entries(value)
}

// Validate before starting a worker so configuration errors reach the caller.
export function prepareMounts(mounts) {
  const result = []
  for (const [dir, files] of entries(mounts)) {
    if (!dir.startsWith('/') || reserved.has(parts(dir.slice(1))[0])) {
      throw TypeError('Expected an absolute mount outside runtime directories: ' + dir)
    }
    if (result.some(([other]) => dir.startsWith(other + '/') || other.startsWith(dir + '/'))) {
      throw TypeError('Overlapping mount: ' + dir)
    }
    const contents = {}
    for (const [name, content] of entries(files)) {
      const segments = parts(name)
      const file = dir + '/' + name
      if (typeof content !== 'string' && !(content instanceof Uint8Array)) {
        throw TypeError('Expected text or Uint8Array for ' + file)
      }
      for (let i = 1; i < segments.length; i++) {
        const parent = segments.slice(0, i).join('/')
        if (Object.hasOwn(files, parent)) throw TypeError('File used as a directory: ' + dir + '/' + parent)
      }
      contents[file] = content
    }
    result.push([dir, contents])
  }
  return result
}

export function mountReadOnly(fs, dir, files) {
  for (const [file, content] of Object.entries(files)) {
    const executable = dir === '/bin' || (dir === '/opt' && file.includes('/bin/'))
    fs.writeFileSync(file, content, { mode: executable ? 0o555 : 0o444 })
  }
  fs.mount(dir)
}
