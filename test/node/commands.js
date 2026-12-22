import { inProject, projectRoot } from '../../node/runtime/project-paths.js'

export function manifest(source) {
  try { return JSON.parse(source) ?? {} }
  catch { return {} }
}

function installCommand(pkg, locked) {
  if (!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length && !pkg.workspaces) return ''
  return locked ? 'npm ci' : 'npm install'
}

export function installPrefix(pkg, locked) {
  const command = installCommand(pkg, locked)
  return command && command + ' && '
}

function quote(value) {
  return '"' + value.replace(/[\\"$]/g, '\\$&') + '"'
}

// A fresh copy has no node_modules. Only suggest a standalone command when
// the terminal doesn't already offer the project's scripts.
export function projectDefaults(sources, selected) {
  const pkg = manifest(sources.get('package.json') ?? '')
  const main = typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//, '') : undefined
  const script = name => /\.[cm]?jsx?$/.test(name)
  const entry = [selected, main, 'index.js'].find(name => sources.has(name) && script(name))
    ?? [...sources.keys()].find(script)
  const active = entry ?? (sources.has('package.json') ? 'package.json' : sources.keys().next().value)
  const install = installPrefix(pkg, sources.has('package-lock.json'))
  const scripts = pkg.scripts ?? {}
  if (scripts.start) return { active, command: install + 'npm start', scripted: true }
  if (scripts.dev) return { active, command: install + 'npm run dev', scripted: true }
  if (!entry && scripts.test) return { active, command: install + 'npm test', scripted: true }
  const program = entry?.endsWith('.jsx') ? 'rolldown' : 'node'
  return { active, command: entry ? install + program + ' ' + quote('./' + entry) : 'ls' }
}

export function npmRun(name) {
  const arg = /^[a-zA-Z0-9_][\w:.-]*$/.test(name) ? name : quote(name)
  return 'npm run ' + (name.startsWith('-') ? '-- ' : '') + arg
}

const pinnedTool = /^(?:@[\w.-]+\/)?[a-z0-9][\w.-]*@\d+\.\d+\.\d+(?:-[\w.-]+)?$/i

// Remember common program invocations, never the setup chain, arbitrary
// options, credentials or other application arguments from terminal history.
export function launchCommand({ program, args, tool, cwd }) {
  if (!inProject(cwd)) return
  const command = [program, ...args].join(' ')
  if (tool) {
    if (!pinnedTool.test(tool) ||
      !/^[\w.-]+(?: [\w:-]+)?$/.test(command)) return
  } else if (!/^node [\w./-]+\.[cm]?js$/.test(command) && !/^npm (?:start|test|run [\w:.-]+)$/.test(command)) return
  return { command, program, tool, cwd }
}

// Split only the plain npm prefixes used by Share. Keep the full command
// visible and portable to older playgrounds. Never skip arbitrary shell code,
// an unpinned global tool or the command under test.
export function reportSetup(command) {
  let rest = command.trim()
  let dir = ''
  const cd = /^cd (?:"([\w. /-]+)"|([\w./-]+))\s+&&\s+/.exec(rest)
  if (cd) {
    const path = (cd[1] ?? cd[2]).replace(/^\.\//, '')
    if (path.split('/').some(part => !part || ['.', '..', 'node_modules', '.git', '.npm', '.cache'].includes(part))) return
    dir = '/' + path
    rest = rest.slice(cd[0].length)
  }
  const global = /^(npm (?:i|install) -g (\S+))\s+&&\s+/.exec(rest)
  if (global) {
    if (!pinnedTool.test(global[2])) return
    rest = rest.slice(global[0].length)
  }
  const local = /^(npm (?:i|install|ci))\s+&&\s+/.exec(rest)
  if (local) rest = rest.slice(local[0].length)
  if (!global && !local) return
  const setup = [global?.[1], local?.[1]].filter(Boolean).join(' && ')
  return { dir, setup, run: rest, tool: global?.[2], local: Boolean(local) }
}

function directory(cwd) {
  return cwd.startsWith(projectRoot + '/') ? cwd.slice(projectRoot.length + 1) + '/' : ''
}

export function projectCommand(sources, active, cwd, launch) {
  const prefix = directory(launch?.cwd ?? cwd)
  const local = prefix ? new Map([...sources].filter(([name]) => name.startsWith(prefix))
    .map(([name, value]) => [name.slice(prefix.length), value])) : sources
  const cd = prefix ? 'cd ' + quote('./' + prefix.slice(0, -1)) + ' && ' : ''
  if (launch && local.size) {
    const install = installPrefix(manifest(local.get('package.json')), local.has('package-lock.json'))
    return cd + (launch.tool ? 'npm install -g ' + launch.tool + ' && ' : '') + install + launch.command
  }
  if (prefix && !local.has('package.json')) return projectDefaults(sources, active).command
  return cd + projectDefaults(local, active?.slice(prefix.length)).command
}

export function restoreCommand(files, bins, cwd, launch) {
  if (!inProject(cwd)) return ''
  const prefix = directory(cwd)
  const actions = []
  if (launch?.cwd === cwd && launch.tool && !bins.includes(launch.program)) {
    actions.push('npm install -g ' + launch.tool)
  }
  const install = installCommand(manifest(files[prefix + 'package.json']), Object.hasOwn(files, prefix + 'package-lock.json'))
  if (install && !Object.keys(files).some(name => name.startsWith(prefix + 'node_modules/'))) {
    actions.push(install)
  }
  return actions.join(' && ')
}
