import { Buffer } from 'buffer/'
import { init, add, commit, checkout } from 'isomorphic-git'
import { InMemoryFS } from '../../node/polyfills/fs/index.js'
import { projectFiles } from '../../node/runtime/project.js'
import { validatePaths } from './snapshots.js'

// Git needs the full Buffer API. Keep that global and the private repository
// isolated from both the page and the workers that execute project code.
globalThis.Buffer = Buffer
const author = { name: 'Playground', email: 'playground@localhost' }
const gitdir = '/history'

async function save(repo, { files, parent, label }) {
  validatePaths([...files.keys()])
  const paths = [], folders = []
  for (const [path, content] of files) {
    if (content === null) folders.push(path)
    else {
      repo.fs.writeFileSync('/home/' + path, Buffer.from(content))
      paths.push(path)
    }
  }
  // Start with an empty index so deletions need no special handling. Checkpoints
  // include ignored project files (e.g. lockfiles), never installed packages.
  if (paths.length) await add({ ...repo, filepath: paths, force: true })
  const id = await commit({
    ...repo, author, parent: parent ? [parent] : [],
    message: label + '\n\nCheckpoint-ID: ' + crypto.randomUUID(),
  })
  const objects = new Map()
  for (const prefix of repo.fs.readdirSync(gitdir + '/objects')) {
    if (!/^[\da-f]{2}$/.test(prefix)) continue
    const dir = gitdir + '/objects/' + prefix
    for (const file of repo.fs.readdirSync(dir)) objects.set(prefix + file, repo.fs.readFileSync(dir + '/' + file))
  }
  return { id, objects, folders }
}

async function load(repo, { id, objects, folders }) {
  for (const [oid, bytes] of objects) {
    repo.fs.writeFileSync(gitdir + '/objects/' + oid.slice(0, 2) + '/' + oid.slice(2), bytes)
  }
  await checkout({ ...repo, ref: id })
  const files = new Map(Object.entries(projectFiles(repo.fs)))
  for (const path of folders) files.set(path, null)
  return files
}

self.onmessage = async ({ data, ports: [reply] }) => {
  try {
    const repo = { fs: new InMemoryFS(), dir: '/home', gitdir, cache: {} }
    await init(repo)
    const result = await (data.files ? save(repo, data) : load(repo, data))
    reply.postMessage({ result })
  } catch (error) {
    reply.postMessage({ error: error.message })
  } finally { reply.close() }
}
