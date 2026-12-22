export const projectRoot = '/workspace'
export const homeDirectory = '/home'

export function inProject(path) {
  return path === projectRoot || path.startsWith(projectRoot + '/')
}

// Older sessions, bundles and SDK checkpoints used /home as the project
// root. Rebase stored locations only, never paths entered in the shell.
export function savedDirectory(cwd = projectRoot) {
  if (cwd === homeDirectory || cwd.startsWith(homeDirectory + '/')) {
    return projectRoot + cwd.slice(homeDirectory.length)
  }
  return cwd
}

export function validatePaths(names) {
  const paths = new Set()
  for (const name of names) {
    if (typeof name !== 'string' || /[\\\p{Cc}\p{Bidi_Control}]/u.test(name)) throw Error('Invalid project path')
    const path = name.replace(/\/$/, '')
    const parts = path.split('/')
    if (path.length > 1024 || parts.length > 64 || parts.some(p =>
      ['', '.', '..', '.git', '.cache', '.npm', 'node_modules', '__proto__'].includes(p))) throw Error('Invalid project path')
    if (paths.has(path)) throw Error('Conflicting project paths')
    paths.add(path)
  }
  // An entry represents a file or an empty directory, never a parent.
  for (const path of paths) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (paths.has(path.slice(0, i))) throw Error('Conflicting project paths')
    }
  }
}
