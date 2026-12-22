import { Buffer } from 'buffer'
import fs from '../../../node/polyfills/fs/index.js'
import promises from '../../../node/polyfills/fs/promises.js'

// Only the isolated benchmark page needs the full Buffer API for Git's index.
globalThis.Buffer = Buffer
const io = {
  ...promises,
  async readFile(path, options) {
    const data = fs.readFileSync(path, options)
    // The editor writes strings. Git expects unencoded reads to return bytes.
    const encoding = typeof options === 'string' ? options : options?.encoding
    return typeof data === 'string' && !encoding ? Buffer.from(data) : data
  },
  async readdir(path) {
    return fs.readdirSync(path).filter(name => name !== 'node_modules')
  },
}
const repo = { fs: { promises: io }, dir: '/home', gitdir: '/checkpoints', cache: {} }
const author = { name: 'Playground', email: 'playground@localhost' }

async function checkpoint(message, paths) {
  const present = []
  for (const filepath of paths) {
    if (fs.existsSync('/home/' + filepath)) present.push(filepath)
    else await git.remove({ ...repo, filepath })
  }
  // Include ignored project files such as Bookshop's package-lock.json.
  if (present.length) await git.add({ ...repo, filepath: present, force: true })
  const oid = await git.commit({ ...repo, message, author })
  await git.writeRef({ ...repo, ref: 'refs/checkpoints/' + oid, value: oid })
  return oid
}

const restore = ref => git.checkout({ ...repo, ref })

export async function run(entries) {
  const project = []
  for (const [path, data] of entries) {
    fs.writeFileSync('/home/' + path, Uint8Array.from(atob(data), c => c.charCodeAt(0)))
    if (!path.split('/').includes('node_modules')) project.push(path)
  }
  const file = 'srv/cat-service.js'
  const original = fs.readFileSync('/home/' + file, 'utf8')
  const samples = new Map()
  async function measure(label, action) {
    const start = performance.now()
    const result = await action()
    const elapsed = performance.now() - start
    if (!samples.has(label)) samples.set(label, [])
    samples.get(label).push(elapsed)
    return result
  }
  const base = await measure('Init + initial checkpoint', async () => {
    await git.init(repo)
    return checkpoint('Initial', project)
  })
  if (JSON.stringify(await git.listFiles(repo)) !== JSON.stringify(project.sort())) throw Error('Incorrect index')
  for (let i = 0; i < 50; i++) {
    const edited = original + '\n// edit ' + i
    fs.writeFileSync('/home/' + file, edited)
    const head = await measure('Checkpoint one edit', () => checkpoint('Edit ' + i, [file]))
    await measure('Switch back', () => restore(base))
    if (fs.readFileSync('/home/' + file, 'utf8') !== original) throw Error('Failed to restore original')
    await measure('Switch forward', () => restore(head))
    if (fs.readFileSync('/home/' + file, 'utf8') !== edited) throw Error('Failed to restore edit')
    fs.writeFileSync('/home/' + file, original + '\n// full ' + i)
    await measure('Restage all + commit', () => checkpoint('Full ' + i, project))
    fs.writeFileSync('/home/' + file, original + '\n// draft ' + i)
    const draft = await measure('Save draft + switch back', async () => {
      const oid = await checkpoint('Draft ' + i, [file])
      await restore(base)
      return oid
    })
    if (fs.readFileSync('/home/' + file, 'utf8') !== original) throw Error('Failed to switch from draft')
    await restore(draft)
    if (fs.readFileSync('/home/' + file, 'utf8') !== original + '\n// draft ' + i) throw Error('Lost draft')
  }
  // Branch from the original and check additions, deletions and binary data.
  await restore(base)
  fs.unlinkSync('/home/' + file)
  fs.writeFileSync('/home/example.bin', Uint8Array.of(0, 255))
  const branch = await checkpoint('Alternative', [file, 'example.bin'])
  const { commit } = await git.readCommit({ ...repo, oid: branch })
  if (commit.parent[0] !== base) throw Error('Incorrect branch parent')
  await restore(base)
  if (fs.existsSync('/home/example.bin') || fs.readFileSync('/home/' + file, 'utf8') !== original) throw Error('Incorrect base')
  await restore(branch)
  if (fs.existsSync('/home/' + file) || fs.readFileSync('/home/example.bin')[1] !== 255) throw Error('Incorrect branch')
  for (const [path, data] of entries) {
    if (path === file) continue
    if (Buffer.from(fs.readFileSync('/home/' + path)).toString('base64') !== data) throw Error('Changed ' + path)
  }
  const timings = {}
  for (const [label, values] of samples) {
    values.sort((a, b) => a - b)
    const ms = p => values[Math.ceil(values.length * p) - 1].toFixed(2)
    timings[label] = { runs: values.length, medianMs: ms(.5), p95Ms: ms(.95), maxMs: ms(1) }
  }
  return { project: project.length, timings }
}
