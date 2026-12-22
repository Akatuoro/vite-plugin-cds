import { connectFilesystem } from '../remote-fs.js'
import { inProject, projectRoot } from '../project-paths.js'

// WASI and Vite both retain references to this fs object. Route their reads
// through the same revision-aware filesystem used by sandboxed Node processes.
// Optimizer output and the Vite client stay local to this worker.
export async function mountProject({ fs, volume }, port, cacheDir) {
  const { remote } = await connectFilesystem(port)
  const Buffer = volume.readFileSync('/dist/client/client.mjs').constructor
  const project = file => typeof file === 'string' && inProject(file) &&
    file !== cacheDir && !file.startsWith(cacheDir + '/')
  const read = (method, ...args) => remote.invoke(projectRoot, method, args)

  function stat(method, file, options) {
    const value = read(method, file, { throwIfNoEntry: options?.throwIfNoEntry })
    if (!value) return
    const { mode, ino, size, mtimeMs } = value
    const number = options?.bigint ? BigInt : Number
    // Supply WASI's full stat interface, including bigint timestamps.
    return Object.assign(volume.statSync('/', { bigint: !!options?.bigint }), {
      mode: number(mode), ino: number(ino), size: number(size),
      atimeMs: number(mtimeMs), mtimeMs: number(mtimeMs), ctimeMs: number(mtimeMs),
      mtime: new Date(mtimeMs),
    })
  }

  function contents(file, options) {
    const data = Buffer.from(read('readFileSync', file))
    const encoding = typeof options === 'string' ? options : options?.encoding
    return encoding ? data.toString(encoding) : data
  }

  function open(file) {
    // WASI uses memfs descriptor operations after open. Unlink the scratch
    // entry immediately so only the open descriptor retains the bytes.
    if (read('statSync', file).isDirectory()) {
      volume.mkdirSync(file, { recursive: true })
      return volume.openSync(file, 'r')
    }
    const scratch = '/.open'
    volume.writeFileSync(scratch, contents(file))
    try { return volume.openSync(scratch, 'r') }
    finally { volume.unlinkSync(scratch) }
  }

  const handlers = {
    readFileSync: contents, openSync: open,
    statSync: (...args) => stat('statSync', ...args),
    lstatSync: (...args) => stat('lstatSync', ...args),
    existsSync: file => read('existsSync', file),
    accessSync: (file, mode) => read('accessSync', file, mode),
    realpathSync: file => read('realpathSync', file),
    readlinkSync: file => read('readlinkSync', file),
    readdirSync: (file, options) => read('readdirSync', file, { withFileTypes: !!options?.withFileTypes }),
  }
  for (const [name, handler] of Object.entries(handlers)) {
    const local = fs[name]
    fs[name] = (file, ...args) => project(file) ? handler(file, ...args) : local(file, ...args)
    const method = name.slice(0, -4)
    if (method === 'open' || !fs.promises[method]) continue
    const original = fs.promises[method].bind(fs.promises)
    fs.promises[method] = async (file, ...args) => project(file) ? handler(file, ...args) : original(file, ...args)
  }
  fs.realpathSync.native = fs.realpathSync

  // Vite streams static assets from public/. memfs streams open paths on
  // their own volume, bypassing the project's openSync hook. Give them a
  // local descriptor so byte ranges and automatic close work as usual.
  const createReadStream = fs.createReadStream
  fs.createReadStream = (file, options) => {
    if (!project(file) || options?.fd != null) return createReadStream(file, options)
    if (typeof options === 'string') options = { encoding: options }
    const fd = open(file)
    try { return createReadStream(file, { ...options, fd }) }
    catch (error) { volume.closeSync(fd); throw error }
  }
}
