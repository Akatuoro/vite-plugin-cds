import path from '../polyfills/path.js'

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })

export function projectFiles(fs) {
  const files = Object.create(null)
  function visit(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    // Empty directories have no file to recreate them on reload.
    if (!entries.length && dir !== '/home' && !dir.split('/').includes('node_modules')) {
      files[dir.slice('/home/'.length) + '/'] = null
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && (dir.includes('/node_modules') || ['.npm', '.cache', '.git'].includes(entry.name))) continue
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) {
        const name = file.slice('/home/'.length)
        const content = fs.readFileSync(file)
        if (typeof content === 'string') files[name] = content
        else {
          try { files[name] = decoder.decode(content) }
          catch { files[name] = content }
        }
      }
    }
  }
  if (fs.existsSync('/home')) visit('/home')
  return files
}

export function changeFile(fs, cwd, { from, to, directory = false, content = '' }) {
  for (const name of [from, to]) {
    if (name === undefined) continue
    if (name.split('/').some(part => !part || ['.', '..', 'node_modules', '.git', '.cache', '.npm'].includes(part))) {
      throw Error('Enter a file path inside the project, outside dependency and cache folders.')
    }
  }
  if (!from && !to) throw Error('A file name is required')
  const source = '/home/' + from
  if (from) {
    const stat = fs.lstatSync(source)
    if (fs.realpathSync(source) !== source || !(directory ? stat.isDirectory() : stat.isFile())) {
      throw Error('The selected item changed. Select it again.')
    }
    if (directory && (cwd === source || cwd.startsWith(source + '/'))) {
      throw Error('Leave this folder in the terminal first.')
    }
    if (!to) return fs.rmSync(source, { recursive: directory })
    if (to.startsWith(from + '/')) throw Error('Cannot move a folder inside itself.')
  }
  const target = '/home/' + to
  const parent = path.dirname(target)
  let existing = parent
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) existing = path.dirname(existing)
  if (fs.realpathSync(existing) !== existing) throw Error('Choose a project folder instead of a link')
  fs.mkdirSync(parent, { recursive: true })
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw Error('That name is already in use')
  if (from) fs.renameSync(source, target)
  else if (directory) fs.mkdirSync(target)
  else fs.writeFileSync(target, content)
}

export function restoreFiles(fs, sources) {
  for (const [name, code] of Object.entries(sources)) {
    const target = path.resolve('/home', name)
    if (name.endsWith('/') && code === null) fs.mkdirSync(target, { recursive: true })
    else fs.writeFileSync(target, code)
  }
}
