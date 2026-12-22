import path from '../polyfills/path.js'
import { digest, installationInputs, installationKeys, pack, unpack } from './installations.js'
import { inProject, projectRoot } from './project-paths.js'

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })

function contentOf(fs, file) {
  const content = fs.readFileSync(file)
  if (typeof content === 'string') return content
  // A SQLite image and other binary files can happen to be valid UTF-8.
  if (content.subarray(0, 512).includes(0)) return content
  try { return decoder.decode(content) }
  catch { return content }
}

export function projectFiles(fs) {
  const files = Object.create(null)
  function visit(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    // Empty directories have no file to recreate them on reload.
    if (!entries.length && dir !== projectRoot && !dir.split('/').includes('node_modules')) {
      files[dir.slice(projectRoot.length + 1) + '/'] = null
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && (dir.includes('/node_modules') || ['.npm', '.cache', '.git'].includes(entry.name))) continue
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) files[file.slice(projectRoot.length + 1)] = contentOf(fs, file)
    }
  }
  if (fs.lstatSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) visit(projectRoot)
  return files
}

// Keep only the names in the last snapshot. This also preserves the walk's
// filtering rules when a write goes through a symbolic link.
export function trackProject(fs) {
  let names
  const dirty = new Set()
  const installed = new Set()
  const { active } = installationCache(fs)
  let globalChanged = false, globalId
  function change(file, event) {
    if (!file) return false
    if (file.startsWith('/usr/local/')) globalChanged = true
    if (!inProject(file)) return false
    // Track npm's hidden lockfile and package writes, independently of
    // later edits to the project's package.json or lockfile.
    if (file.endsWith('/package.json') || file.endsWith('/.package-lock.json')) {
      const modules = file.indexOf('/node_modules/')
      if (modules >= 0) installed.add(file.slice(projectRoot.length, modules))
    }
    // A rename event includes creates and removals, which can also change
    // empty-directory markers anywhere along the path.
    if (event === 'rename') names = undefined
    else if (names?.has(file.slice(projectRoot.length + 1))) dirty.add(file)
    return true
  }
  function changedInstalls() {
    if (!installed.size) return []
    const tree = layout(fs, projectRoot)
    const changed = []
    for (const dir of installed) {
      const path = tree.installs.get(dir)
      if (path) {
        active.set(dir, { ino: fs.statSync(path).ino, key: tree.key(dir) })
        changed.push([dir, path])
      } else active.delete(dir)
    }
    installed.clear()
    return changed
  }

  // Only a completed npm invocation can publish a new image. Editing a
  // manifest later mustn't relabel that image as a different installation.
  async function archive(store) {
    const changed = changedInstalls()
    if (globalChanged) {
      globalChanged = false
      // A failed save still leaves the new tools in memory. Only undefined
      // (no global install yet) allows a checkpoint to supply an older image.
      globalId = null
      const image = await pack(fs)
      await store(image)
      globalId = image.id
    }
    for (const [dir, path] of changed) {
      const entry = active.get(dir)
      const image = await pack(fs, path)
      await store(image)
      entry.image = { dir, id: image.id, signature: await digest(entry.key) }
    }
  }

  function images() {
    const result = []
    if (globalId) result.push({ id: globalId, dir: null })
    for (const [dir, { image, ino }] of active) {
      if (image && fs.lstatSync(projectRoot + dir + '/node_modules', { throwIfNoEntry: false })?.ino === ino) result.push(image)
    }
    return result
  }

  async function restore(sources, images, load) {
    replaceProject(fs, sources, images)
    const tree = layout(fs, projectRoot)
    const missing = []
    for (const image of images) {
      const { id, dir, signature } = image
      // Only a fresh session needs to load its global tools. Old checkpoints
      // may reference an earlier CLI, even after an explicit npm uninstall -g.
      if (dir === null ? globalId !== undefined : active.has(dir) || !tree.folders.has(dir)) continue
      const key = dir === null ? undefined : tree.key(dir)
      if (key !== undefined && await digest(key) !== signature) continue
      const target = dir === null ? undefined : projectRoot + dir + '/node_modules'
      try {
        const { bytes } = await load({ id })
        await unpack(fs, target, { id, bytes })
        if (target) active.set(dir, { ino: fs.statSync(target).ino, key, image })
        else globalId = id
      } catch (error) {
        missing.push(error.message)
      }
    }
    // Writes during extraction have already been associated with their image.
    installed.clear()
    globalChanged = false
    return missing
  }

  function snapshot() {
    changedInstalls()
    globalChanged = false
    if (!names) {
      dirty.clear()
      const files = projectFiles(fs)
      names = new Set(Object.keys(files))
      return { files }
    }
    const updates = Object.create(null)
    for (const file of dirty) {
      updates[file.slice(projectRoot.length + 1)] = contentOf(fs, file)
    }
    dirty.clear()
    return { updates }
  }
  return { change, snapshot, archive, images, restore }
}

export function changeFile(fs, cwd, { from, to, directory = false, content = '' }) {
  for (const name of [from, to]) {
    if (name === undefined) continue
    if (name.split('/').some(part => !part || ['.', '..', 'node_modules', '.git', '.cache', '.npm'].includes(part))) {
      throw Error('Enter a file path inside the project, outside dependency and cache folders.')
    }
  }
  if (!from && !to) throw Error('A file name is required')
  const source = projectRoot + '/' + from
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
  const target = projectRoot + '/' + to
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

export function restoreFiles(fs, sources, root = projectRoot) {
  for (const [name, code] of Object.entries(sources)) {
    const target = path.resolve(root, name)
    if (!target.startsWith(root + '/')) throw Error('Expected a file inside the project')
    if (name.endsWith('/') && code === null) fs.mkdirSync(target, { recursive: true })
    else fs.writeFileSync(target, code)
  }
}

const hidden = ['.git', '.npm', '.cache']
const installations = new WeakMap()

function installationCache(fs) {
  if (!installations.has(fs)) installations.set(fs, { active: new Map(), inactive: new Map() })
  return installations.get(fs)
}

// Identify installations without walking node_modules. Include workspace
// manifests, since npm can hoist dependencies into an ancestor directory.
function layout(fs, root) {
  const folders = new Set()
  const installs = new Map()
  const manifests = []
  function visit(dir) {
    folders.add(dir)
    for (const entry of fs.readdirSync(root + dir, { withFileTypes: true })) {
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') installs.set(dir, root + file)
        else if (!hidden.includes(entry.name)) visit(file)
      } else if (installationInputs.includes(entry.name)) {
        manifests.push([file, entry.isFile() ? contentOf(fs, root + file) : null])
      }
    }
  }
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) visit('')
  return { folders, installs, key: installationKeys(manifests) }
}

// Build the new tree first. Moving whole installations preserves modes, npm
// binaries and links. Park incompatible installs outside the process mounts
// so a trip back through history doesn't throw away a working environment.
export function replaceProject(fs, sources, images) {
  for (const name of Object.keys(sources)) {
    if (name.replace(/\/$/, '').split('/').some(part =>
      ['', '.', '..', 'node_modules', ...hidden].includes(part))) {
      throw Error('Expected project files outside dependency and cache folders')
    }
  }
  const stage = '/.project-' + crypto.randomUUID()
  const { active, inactive: cache } = installationCache(fs)
  fs.mkdirSync(stage)
  try {
    restoreFiles(fs, sources, stage)
    const previous = layout(fs, projectRoot)
    const next = layout(fs, stage)
    for (const [dir, source] of previous.installs) {
      const known = active.get(dir)
      const key = known?.ino === fs.statSync(source).ino ? known.key : previous.key(dir)
      const parked = '/.install-' + crypto.randomUUID()
      if (cache.has(key)) {
        fs.rmSync(cache.get(key).parked, { recursive: true, force: true })
        cache.delete(key)
      }
      fs.renameSync(source, parked)
      cache.set(key, { dir, parked, image: known?.ino === fs.statSync(parked).ino ? known.image : undefined })
    }
    for (const dir of next.folders) {
      if (previous.folders.has(dir)) {
        for (const name of hidden) {
          const file = dir + '/' + name
          if (fs.lstatSync(projectRoot + file, { throwIfNoEntry: false })?.isDirectory()) {
            fs.renameSync(projectRoot + file, stage + file)
          }
        }
      }
    }
    active.clear()
    for (const [key, { dir, parked, image }] of cache) {
      if (!next.folders.has(dir) || key !== next.key(dir)) continue
      if (images && images.find(item => item.dir === dir)?.id !== image?.id) continue
      const saved = fs.lstatSync(parked, { throwIfNoEntry: false })
      if (saved?.isDirectory()) {
        fs.renameSync(parked, stage + dir + '/node_modules')
        active.set(dir, { ino: saved.ino, key, image })
      }
      cache.delete(key)
    }
    while (cache.size > 3) {
      const [oldest, { parked }] = cache.entries().next().value
      fs.rmSync(parked, { recursive: true, force: true })
      cache.delete(oldest)
    }
    fs.rmSync(projectRoot, { recursive: true, force: true })
    fs.renameSync(stage, projectRoot)
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw error
  }
}
