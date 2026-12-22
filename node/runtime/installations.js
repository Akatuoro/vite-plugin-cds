// Installation images stay out of Git and shared links. A full session
// export can include them. Keep links, executable modes,
// empty directories and binary files, including npm's hidden lockfile.
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true })
const globalRoots = ['/usr/local/lib/node_modules', '/usr/local/bin']

export const installationInputs = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc']

// Paths start with / relative to the project root. Both the filesystem and
// the editor must include nested workspace manifests, in the same order.
export function installationKeys(manifests) {
  manifests.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  return dir => JSON.stringify([dir, manifests.filter(([file]) => file.startsWith(dir + '/'))])
}

export async function digest(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

function transform(bytes, stream) {
  return new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()
}

// Bound expanded data while streaming, before parsing an imported archive.
export async function inflateGzip(bytes, limit) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  if (limit === undefined) return new Response(stream).arrayBuffer()
  return new Response(stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      limit -= chunk.byteLength
      if (limit < 0) throw Error('Session expands beyond the import limit')
      controller.enqueue(chunk)
    },
  }))).arrayBuffer()
}

export async function pack(fs, local) {
  const records = [], chunks = []
  let length = 0
  function visit(file, name) {
    if (file === '/usr/local/bin/node') return
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return
    const mode = stat.mode & 0o777
    if (stat.isDirectory()) {
      records.push([name, mode])
      for (const entry of fs.readdirSync(file).sort()) visit(file + '/' + entry, name + '/' + entry)
    } else if (stat.isSymbolicLink()) {
      records.push([name, mode, fs.readlinkSync(file)])
    } else if (stat.isFile()) {
      const content = fs.readFileSync(file)
      const text = typeof content === 'string'
      const bytes = text ? encoder.encode(content) : content
      records.push([name, mode, bytes.byteLength, text])
      chunks.push(bytes)
      length += bytes.byteLength
    }
  }
  const roots = local ? [local] : globalRoots
  roots.forEach((root, index) => visit(root, String(index)))
  const header = encoder.encode(JSON.stringify(records))
  const raw = new Uint8Array(4 + header.byteLength + length)
  new DataView(raw.buffer).setUint32(0, header.byteLength)
  raw.set(header, 4)
  let offset = 4 + header.byteLength
  for (const chunk of chunks) {
    raw.set(chunk, offset)
    offset += chunk.byteLength
  }
  const bytes = await transform(raw, new CompressionStream('gzip'))
  return { id: await digest(bytes), bytes }
}

function clearGlobal(fs) {
  fs.rmSync(globalRoots[0], { recursive: true, force: true })
  for (const entry of fs.readdirSync(globalRoots[1])) {
    if (entry !== 'node') fs.rmSync(globalRoots[1] + '/' + entry, { recursive: true, force: true })
  }
}

// Resolve destinations from the runtime's own roots, never from an archive.
// Check the whole directory structure and the payload before writing. Install
// links last so a link can never redirect a subsequent write.
async function decodeInstallation(local, { bytes, id }, limit) {
  if (!bytes || await digest(bytes) !== id) throw Error('Missing or damaged npm installation')
  const raw = await inflateGzip(bytes, limit)
  const length = new DataView(raw).getUint32(0)
  if (limit !== undefined && length > 32 * 1024 ** 2) throw Error('Installation index too large')
  const records = JSON.parse(decoder.decode(new Uint8Array(raw, 4, length)))
  if (!Array.isArray(records) || limit !== undefined && records.length > 100000) throw Error('Invalid npm installation index')
  const roots = local ? [local] : globalRoots
  const directories = new Set(), seen = new Set(), links = []
  let offset = 4 + length
  for (const record of records) {
    if (!Array.isArray(record)) throw Error('Invalid npm installation entry')
    const [name, mode, value, text] = record
    if (typeof name !== 'string' || (limit !== undefined && name.length > 4096) ||
        !(record.length === 2 || record.length === 3 && typeof value === 'string' && value && !value.includes('\0') ||
          record.length === 4 && typeof value === 'number' && typeof text === 'boolean')) {
      throw Error('Invalid npm installation entry')
    }
    const [index, ...parts] = name.split('/')
    const root = roots[index]
    if (!/^[01]$/.test(index) || !root || seen.has(name) ||
        (parts.length ? !directories.has(name.slice(0, name.lastIndexOf('/'))) : value !== undefined) ||
        parts.some(part => !part || part === '.' || part === '..' || part.includes('\0')) ||
        name === '1/node' || !Number.isInteger(mode) || mode < 0 || mode > 0o777) {
      throw Error('Invalid npm installation path')
    }
    seen.add(name)
    record[0] = root + name.slice(1)
    if (value === undefined) directories.add(name)
    else if (typeof value === 'string') links.push([value, record[0]])
    else {
      if (!Number.isSafeInteger(value) || value < 0) throw Error('Invalid npm installation size')
      const data = new Uint8Array(raw, offset, value)
      record[2] = text ? decoder.decode(data) : data
      offset += value
    }
  }
  if (offset !== raw.byteLength || !directories.has(local ? '0' : '1')) throw Error('Incomplete npm installation')
  return { records, links, size: raw.byteLength }
}

export async function inspectInstallation(local, image, limit) {
  return (await decodeInstallation(local, image, limit)).size
}

export async function unpack(fs, local, image) {
  const { records, links } = await decodeInstallation(local, image)
  if (!local) clearGlobal(fs)
  for (const [file, mode, content, text] of records) {
    if (content === undefined) fs.mkdirSync(file, { recursive: true, mode })
    else if (text !== undefined) fs.writeFileSync(file, content, { mode })
  }
  for (const [target, file] of links) fs.symlinkSync(target, file)
}
