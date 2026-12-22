import { digest, inflateGzip, inspectInstallation } from '../../node/runtime/installations.js'
import { bugReport, decode, encode, validateCommand, validatePaths } from './snapshots.js'
import { launchCommand } from './commands.js'
import { inProject, projectRoot, savedDirectory } from '../../node/runtime/project-paths.js'

// File layout: magic, SHA-256 and big-endian size of the gzipped manifest,
// followed by the manifest and each already compressed npm image once.
// Store logical snapshots so imports never feed foreign objects to Git.
const magic = 'node-playground-session-v1\n'
const headerSize = magic.length + 64 + 4
const MiB = 1024 ** 2
const maxBundle = 256 * MiB
const maxManifest = 64 * MiB
const maxExpanded = 512 * MiB
export const maxCheckpoints = 512
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const index = (value, length) => Number.isSafeInteger(value) && value >= 0 && value < length

function check(valid, field) {
  if (!valid) throw Error('Invalid session ' + field)
}

function text(value, limit = 1024) {
  check(typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Bidi_Control}]/u.test(value), 'text')
  return value
}

function directory(value) {
  check(value === undefined || typeof value === 'string', 'folder')
  const cwd = savedDirectory(value)
  if (cwd === projectRoot) return cwd
  check(inProject(cwd) && !cwd.endsWith('/'), 'folder')
  validatePaths([cwd.slice(projectRoot.length + 1)])
  return cwd
}

function state(snapshot, images) {
  const { active, selection, custom, launch, installations = [] } = snapshot
  const result = { cwd: directory(snapshot.cwd), report: bugReport(snapshot.report), installations: [] }
  if (result.report?.installOnce && hash(snapshot.prepared) && installations?.length) result.prepared = snapshot.prepared
  if (active !== undefined) result.active = text(active, 4096)
  if (selection !== undefined) {
    check(Array.isArray(selection) && selection.length === 2 &&
      selection.every(n => index(n, 2 ** 31)) && selection[0] <= selection[1], 'selection')
    result.selection = selection
  }
  if (custom !== undefined && custom !== '') validateCommand(custom)
  result.custom = custom ?? ''
  if (launch) {
    const [program, ...args] = text(launch.command, 2048).split(' ')
    const tool = launch.tool === undefined ? undefined : text(launch.tool)
    result.launch = launchCommand({ program, args, tool, cwd: directory(launch.cwd) })
    check(result.launch, 'launch command')
  }
  check(Array.isArray(installations) && installations.length <= 1024, 'installations')
  const dirs = new Set()
  for (const { id, dir, signature } of installations) {
    check(hash(id) && !dirs.has(dir), 'installation')
    dirs.add(dir)
    if (dir !== null) {
      check(typeof dir === 'string' && (dir === '' || dir.startsWith('/')) && hash(signature), 'installation folder')
      if (dir) validatePaths([dir.slice(1) + '/package.json'])
    }
    const local = dir === null ? undefined : projectRoot + dir + '/node_modules'
    check(!images.has(id) || Boolean(images.get(id)) === Boolean(local), 'installation scope')
    images.set(id, local)
    result.installations.push(dir === null ? { id, dir } : { id, dir, signature })
  }
  return result
}

function metadata(data, images, files) {
  const { current, forward, points, working, name, label } = data
  check(Array.isArray(points) && points.length <= maxCheckpoints, 'checkpoint count')
  check(current === null || index(current, points.length), 'current checkpoint')
  check(Array.isArray(forward) && forward.length <= points.length &&
    new Set(forward).size === forward.length && forward.every(id => index(id, points.length) && id !== current), 'forward history')
  const snapshot = item => ({ ...state(item, images), files: files(item.files) })
  return {
    name: name === undefined ? undefined : text(name, 80),
    label: label === undefined ? undefined : text(label),
    current, forward, working: snapshot(working),
    points: points.map((point, i) => {
      const { name, label, command, parent, draft, time } = point
      // Parents precede children, so cycles and cross-session links are impossible.
      check(parent === null || index(parent, i), 'checkpoint parent')
      check(index(time, 8640000000000000) && typeof draft === 'boolean', 'checkpoint')
      validateCommand(command)
      return { ...snapshot(point), name: text(name, 80), label: text(label, 2048), command, parent, draft, time }
    }),
  }
}

// Apply identical bounds on export and import. Reusing the same large file
// many times still costs space when rebuilding the Git snapshots.
function checkSources() {
  let entries = 0, bytes = 0
  const lengths = new Map()
  return files => {
    entries += files.length
    check(entries <= 250000, 'file count')
    validatePaths(files.map(([path]) => path))
    for (const [path, content] of files) {
      check(path.endsWith('/') === (content === null), 'file reference')
      if (content === null) continue
      if (!lengths.has(content)) {
        check(typeof content === 'string' || content instanceof Uint8Array, 'file contents')
        lengths.set(content, typeof content === 'string' ? encoder.encode(content).byteLength : content.byteLength)
      }
      bytes += lengths.get(content)
    }
    check(bytes <= maxExpanded, 'expanded history size')
  }
}

function checkInstallations(data, expanded) {
  for (const { installations } of [data.working, ...data.points]) {
    const bytes = installations.reduce((sum, image) => sum + expanded.get(image.id), 0)
    check(bytes <= maxExpanded, 'expanded installation size')
  }
}

// Share unchanged source bytes between the working copy and every branch.
export async function sessionBundle(data, loadImage) {
  const images = new Map(), contents = [], ids = new Map()
  const validate = checkSources()
  const encodeFile = ([path, value]) => {
    if (value === null) return [path, null]
    const binary = value instanceof Uint8Array
    const key = binary ? 'b' + encode(value) : 't' + value
    if (!ids.has(key)) {
      ids.set(key, contents.length)
      contents.push(binary ? { bytes: key.slice(1) } : value)
    }
    return [path, ids.get(key)]
  }
  const encodeFiles = files => {
    const entries = [...files]
    validate(entries)
    return entries.map(encodeFile)
  }
  function portable(point) {
    // Locations outside the saved project (e.g. /tmp) cannot travel with it.
    let cwd
    try { cwd = directory(point.cwd) } catch { cwd = projectRoot }
    return { ...point, cwd, installations: loadImage ? point.installations : [] }
  }
  const info = metadata({ ...data, working: portable(data.working), points: data.points.map(portable) }, images, encodeFiles)
  check(contents.length <= 100000, 'file count')
  const archives = [], sizes = [], expanded = new Map()
  let total = 0, remaining = maxExpanded
  for (const [id, local] of images) {
    const bytes = await loadImage(id)
    const size = await inspectInstallation(local, { id, bytes }, remaining)
    expanded.set(id, size)
    remaining -= size
    total += bytes.byteLength
    if (total > maxBundle) throw Error('Bundle exceeds 256 MiB. Export without npm installations.')
    archives.push(bytes)
    sizes.push([id, bytes.byteLength])
  }
  checkInstallations(info, expanded)
  const json = new Blob([JSON.stringify({ ...info, contents, sizes })])
  if (json.size > maxManifest) throw Error('Session sources and history exceed 64 MiB')
  const manifest = await new Response(json.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  if (total + manifest.byteLength + headerSize > maxBundle) throw Error('Bundle exceeds 256 MiB')
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, manifest.byteLength)
  return new Blob([magic, await digest(manifest), size, manifest, ...archives], { type: 'application/octet-stream' })
}

export async function readSessionBundle(file) {
  if (file.size > maxBundle) throw Error('Session bundle exceeds 256 MiB')
  const header = await file.slice(0, headerSize).arrayBuffer()
  if (header.byteLength !== headerSize || decoder.decode(header.slice(0, magic.length)) !== magic) {
    throw Error('Choose a Node Playground session bundle (.node-session).')
  }
  const length = new DataView(header).getUint32(headerSize - 4)
  check(length <= maxManifest && headerSize + length <= file.size, 'manifest size')
  let offset = headerSize + length
  const manifest = await file.slice(headerSize, offset).arrayBuffer()
  check(await digest(manifest) === decoder.decode(header.slice(magic.length, headerSize - 4)), 'manifest checksum')
  const data = JSON.parse(decoder.decode(await inflateGzip(manifest, maxManifest)))
  check(Array.isArray(data.contents) && data.contents.length <= 100000, 'file count')
  const contents = data.contents.map(value => {
    if (typeof value === 'string') return value
    check(typeof value?.bytes === 'string', 'binary file')
    return decode(value.bytes)
  })
  const validate = checkSources()
  const decodeFiles = files => {
    check(Array.isArray(files) && files.length <= 250000, 'file count')
    const decoded = files.map(entry => {
      check(Array.isArray(entry) && entry.length === 2, 'file')
      const [path, id] = entry
      check(id === null || index(id, contents.length), 'file reference')
      return [path, id === null ? null : contents[id]]
    })
    validate(decoded)
    return new Map(decoded)
  }
  const required = new Map(), images = new Map()
  const session = metadata(data, required, decodeFiles)
  check(Array.isArray(data.sizes) && data.sizes.length === required.size, 'archive count')
  const expanded = new Map()
  let remaining = maxExpanded
  for (const entry of data.sizes) {
    check(Array.isArray(entry) && entry.length === 2, 'archive entry')
    const [id, size] = entry
    check(required.has(id) && !images.has(id) && index(size, maxBundle) && size > 0 && offset + size <= file.size, 'archive')
    const bytes = await file.slice(offset, offset + size).arrayBuffer()
    const sizeOnDisk = await inspectInstallation(required.get(id), { bytes, id }, remaining)
    expanded.set(id, sizeOnDisk)
    remaining -= sizeOnDisk
    images.set(id, bytes)
    offset += size
  }
  check(offset === file.size, 'bundle length')
  checkInstallations(session, expanded)
  return { ...session, images }
}
