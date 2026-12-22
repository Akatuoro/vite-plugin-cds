import path from '../polyfills/path.js'

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })

function contentOf(fs, file) {
  const content = fs.readFileSync(file)
  if (typeof content === 'string') return content
  try { return decoder.decode(content) }
  catch { return content }
}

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
      else if (entry.isFile()) files[file.slice('/home/'.length)] = contentOf(fs, file)
    }
  }
  if (fs.existsSync('/home')) visit('/home')
  return files
}

// Keep only the names in the last snapshot. This also preserves the walk's
// filtering rules when a write goes through a symbolic link.
export function trackProject(fs) {
  let names
  const dirty = new Set()
  function change(file, event) {
    if (!file || file.startsWith('/opt/')) return false
    // A rename event includes creates and removals, which can also change
    // empty-directory markers anywhere along the path.
    if (event === 'rename') names = undefined
    else if (file.startsWith('/home/') && names?.has(file.slice('/home/'.length))) dirty.add(file)
    return true
  }
  function snapshot() {
    if (!names) {
      dirty.clear()
      const files = projectFiles(fs)
      names = new Set(Object.keys(files))
      return { files }
    }
    const updates = Object.create(null)
    for (const file of dirty) {
      updates[file.slice('/home/'.length)] = contentOf(fs, file)
    }
    dirty.clear()
    return { updates }
  }
  return { change, snapshot }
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

export function restoreFiles(fs, sources, root = '/home') {
  for (const [name, code] of Object.entries(sources)) {
    const target = path.resolve(root, name)
    if (name.endsWith('/') && code === null) fs.mkdirSync(target, { recursive: true })
    else fs.writeFileSync(target, code)
  }
}

// Build a clean working tree without following old project links. Moving an
// install as a directory preserves hidden npm binaries and symlinks.
export function replaceProject(fs, sources) {
  for (const name of Object.keys(sources)) {
    if (name.replace(/\/$/, '').split('/').some(part =>
      ['', '.', '..', 'node_modules', '.git', '.cache', '.npm'].includes(part))) {
      throw Error('Expected project files outside dependency and cache folders')
    }
  }
  const stage = '/.project-' + crypto.randomUUID()
  fs.mkdirSync(stage)
  function unchanged(dir, file) {
    const name = dir + '/' + file
    const path = '/home' + name
    const stat = fs.lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return !fs.existsSync(stage + name)
    return stat.isFile() && contentOf(fs, path) === sources[name.slice(1)]
  }
  function reuse(dir) {
    const source = '/home' + dir
    const target = stage + dir
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.isDirectory() &&
          fs.lstatSync(source + '/' + entry.name, { throwIfNoEntry: false })?.isDirectory()) {
        reuse(dir + '/' + entry.name)
      }
    }
    for (const name of ['.git', '.npm', '.cache', 'node_modules']) {
      if (!fs.lstatSync(source + '/' + name, { throwIfNoEntry: false })?.isDirectory()) continue
      if (name === 'node_modules' && !['package.json', 'package-lock.json', 'npm-shrinkwrap.json']
        .every(file => unchanged(dir, file))) continue
      fs.renameSync(source + '/' + name, target + '/' + name)
    }
  }
  try {
    restoreFiles(fs, sources, stage)
    if (fs.lstatSync('/home', { throwIfNoEntry: false })?.isDirectory()) reuse('')
    fs.rmSync('/home', { recursive: true, force: true })
    fs.renameSync(stage, '/home')
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw error
  }
}
