import { homeDirectory } from './project-paths.js'

const prefix = homeDirectory + '/'

// npm's download cache can dwarf the installed packages already saved by
// the playground. CAP's port bindings only describe live processes. Don't
// exclude other dotfiles or a user's own files inside .npm and .cds.
function transient(name) {
  return /^\.npm\/(?:_cacache|_logs|_npx|_update-notifier-last-checked)(?:\/|$)/.test(name) ||
    /^\.cds\/services\/\d+\.json$/.test(name)
}

// The home tree is private to the session and never part of a project
// snapshot. Record symlinks themselves, including dangling links, and avoid
// following one while restoring a different entry.
export function trackHome(fs, entries) {
  if (!fs.lstatSync(homeDirectory).isDirectory() || fs.readdirSync(homeDirectory).length) {
    throw Error('Open the saved home before writing any home files')
  }
  const dirty = new Set()
  let known = new Map()
  const links = []
  for (const [name, entry] of entries) {
    if (name.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Invalid home path')
    if (transient(name)) continue
    const file = prefix + name
    if (entry.link !== undefined) {
      links.push([file, entry.link])
      continue
    }
    if (entry.data === undefined) {
      fs.mkdirSync(file, { recursive: true })
      fs.chmodSync(file, entry.mode)
    } else fs.writeFileSync(file, entry.data, { mode: entry.mode })
    known.set(file, fs.lstatSync(file).ino)
  }
  for (const [file, link] of links) {
    // A conflicting entry from another tab mustn't redirect a nested link.
    const parent = file.slice(0, file.lastIndexOf('/'))
    if (fs.realpathSync(parent) !== parent) throw Error('Invalid home link')
    fs.symlinkSync(link, file)
    known.set(file, fs.lstatSync(file).ino)
  }

  function change(file) {
    if (!file || (file !== homeDirectory && !file.startsWith(prefix))) return false
    if (transient(file.slice(prefix.length))) return false
    dirty.add(file)
    return true
  }

  // A single rename can move a whole tree. Compare inode numbers to find
  // moves and removals, but copy file contents only for changed entries.
  function changes() {
    if (!dirty.size) return
    const next = new Map(), updates = []
    function visit(dir) {
      for (const name of fs.readdirSync(dir)) {
        const file = dir + '/' + name
        const relative = file.slice(prefix.length)
        if (transient(relative)) continue
        const stat = fs.lstatSync(file)
        next.set(file, stat.ino)
        if (known.get(file) !== stat.ino || dirty.has(file)) {
          const entry = { mode: stat.mode & 0o7777 }
          if (stat.isSymbolicLink()) entry.link = fs.readlinkSync(file)
          else if (stat.isFile()) entry.data = fs.readFileSync(file)
          updates.push([relative, entry])
        }
        if (stat.isDirectory()) visit(file)
      }
    }
    if (fs.lstatSync(homeDirectory, { throwIfNoEntry: false })?.isDirectory()) visit(homeDirectory)
    for (const file of known.keys()) if (!next.has(file)) updates.push([file.slice(prefix.length), undefined])
    known = next
    dirty.clear()
    if (updates.length) return updates
  }
  return { change, changes }
}
