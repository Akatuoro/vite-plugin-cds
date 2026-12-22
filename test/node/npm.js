import { validateCommand } from './snapshots.js'

// Only registry package names and optional versions or tags. Never interpolate
// a URL parameter into a shell command, or accept npm's path and git specs.
export function packageSpec(input) {
  const match = /^((?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~][\w.~-]*)(?:@([~^]?[a-z0-9][\w.+-]*|\*))?$/i.exec(input)
  if (!match || match[1].length > 214 || input.length > 300 || ['node_modules', 'favicon.ico'].includes(match[1])) {
    throw Error('Enter an npm package name, optionally with a version or tag.')
  }
  return { name: match[1], version: match[2] || 'latest' }
}

export function npmProject(params) {
  const spec = params.get('npm')
  const { name, version } = packageSpec(spec)
  const command = params.get('command') ?? 'npm install && node index.mjs'
  validateCommand(command)
  const manifest = { private: true, type: 'module', dependencies: { [name]: version } }
  const example = [
    'import * as pkg from ' + JSON.stringify(name), '',
    "console.log('Exports', Object.keys(pkg))",
    'console.log(pkg.default ?? pkg)', '',
  ].join('\n')
  const files = new Map([
    ['package.json', JSON.stringify(manifest, null, 2) + '\n'],
    ['index.mjs', example],
  ])
  return { files, active: 'index.mjs', name: spec, command }
}
