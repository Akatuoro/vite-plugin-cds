import { validateCommand, validatePaths } from './snapshots.js'

const api = 'https://api.github.com'
const limit = 10 * 1024 * 1024
const invalid = 'Enter a public GitHub repository or Gist URL.'
const encodePath = path => path.split('/').map(encodeURIComponent).join('/')

export function githubParams(input) {
  const match = input.trim().match(/^https:\/\/(gist\.)?github\.com\/([^?#]+)(?:[?#].*)?$/i)
  if (!match) throw Error(invalid)
  const parts = match[2].replace(/\/$/, '').split('/').map(decodeURIComponent)
  const params = new URLSearchParams()
  if (match[1]) {
    if (parts.length > 1) parts.shift()
    if (parts.length > 2) throw Error(invalid)
    params.set('gist', parts[0])
    if (parts[1]) params.set('ref', parts[1])
  } else {
    const [owner, repo, type, ref, ...path] = parts
    if (!repo || (parts.length > 2 && (type !== 'tree' || !ref))) throw Error(invalid)
    params.set('github', owner + '/' + repo.replace(/\.git$/, ''))
    if (ref) params.set('ref', ref)
    if (path.length) params.set('path', path.join('/'))
  }
  source(params)
  return params
}

function source(params) {
  const repo = params.get('github')
  const gist = params.get('gist')
  const ref = params.get('ref')
  const path = params.get('path') || ''
  if (gist !== null) {
    if (repo !== null || !/^[a-f0-9]+$/i.test(gist) || path || (ref && !/^[a-f0-9]+$/i.test(ref))) throw Error(invalid)
  } else if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) throw Error(invalid)
  if (ref) validatePaths([ref])
  if (path) validatePaths([path])
  return { repo, gist, ref, path: path.replace(/\/$/, '') }
}

async function request(url, signal, accept = 'application/vnd.github+json') {
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', headers: { accept } })
  if (response.status === 404) throw Error('GitHub could not find this public project or revision.')
  if ([403, 429].includes(response.status)) throw Error('GitHub denied access or reached its request limit. Try again later.')
  if (!response.ok) throw Error('GitHub download failed (HTTP ' + response.status + ').')
  return response
}

async function repository({ repo, ref, path }, signal) {
  const root = api + '/repos/' + repo
  const commit = await request(root + '/commits/' + encodeURIComponent(ref || 'HEAD'), signal, 'application/vnd.github.sha')
  const sha = (await commit.text()).trim()
  if (!/^[a-f0-9]{40}$/i.test(sha)) throw Error('Could not resolve the GitHub revision.')
  const tree = await (await request(root + '/git/trees/' + sha + '?recursive=1', signal)).json()
  if (tree.truncated) throw Error('GitHub returned an incomplete file tree. Choose a smaller repository.')
  const prefix = path ? path + '/' : ''
  const entries = []
  for (const file of tree.tree) {
    if (file.type === 'tree' || !file.path.startsWith(prefix)) continue
    const name = file.path.slice(prefix.length)
    if (name.split('/').some(part => ['node_modules', '.git', '.cache', '.npm'].includes(part))) continue
    if (file.type !== 'blob' || file.mode === '120000') throw Error('Submodules and symbolic links are unsupported. Choose a different folder.')
    entries.push({ name, size: file.size, url: 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/' + encodePath(file.path) })
  }
  return { name: repo + (path ? '/' + path : ''), entries }
}

async function snippet({ gist, ref }, signal) {
  const data = await (await request(api + '/gists/' + gist + (ref ? '/' + ref : ''), signal)).json()
  if (data.truncated) throw Error('GitHub returned an incomplete Gist.')
  const entries = Object.values(data.files).map(file => {
    const entry = { name: file.filename, size: file.size }
    if (file.truncated || file.encoding === 'base64') {
      const url = new URL(file.raw_url)
      if (url.origin !== 'https://gist.githubusercontent.com') throw Error('Unexpected Gist file host.')
      entry.url = url.href
    } else {
      if (typeof file.content !== 'string') throw Error('Missing Gist file contents.')
      entry.content = file.content
    }
    return entry
  })
  return { name: 'Gist ' + gist, entries }
}

export async function importGithub(params, progress) {
  const input = source(params)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90000)
  try {
    const { signal } = controller
    const { name, entries } = await (input.gist ? snippet : repository)(input, signal)
    if (!entries.length) throw Error('No files found. Check the project and folder path.')
    if (entries.length > 500 || entries.reduce((sum, file) => sum + file.size, 0) > limit) {
      throw Error('Import exceeds 500 files or 10 MiB. Choose a smaller folder.')
    }
    validatePaths(entries.map(file => file.name))
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let index = 0, completed = 0
    async function download() {
      while (index < entries.length) {
        const file = entries[index++]
        if (file.url) {
          const response = await request(file.url, signal, '*/*')
          const bytes = new Uint8Array(await response.arrayBuffer())
          if (bytes.length !== file.size) throw Error('Incomplete download of ' + file.name)
          try { file.content = decoder.decode(bytes) }
          catch { file.content = bytes }
        }
        progress?.(++completed, entries.length)
      }
    }
    await Promise.all(Array.from({ length: 6 }, download))
    const files = new Map(entries.map(file => [file.name, file.content]))
    const command = params.get('command')
    if (command !== null) validateCommand(command)
    return { name, files, command }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
