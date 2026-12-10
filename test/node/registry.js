import { unpackTar } from 'modern-tar'
import { Buffer } from '../../node/polyfills/buffer.js'
import { createHash } from '../../node/polyfills/crypto.js'
import { EventEmitter } from '../../node/polyfills/events.js'
import fs from '../../node/polyfills/fs/index.js'

async function download(uri, options = {}) {
  const url = new URL(uri)
  if (url.origin !== 'https://registry.npmjs.org') throw Error('Unsupported registry')
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: options.signal,
    headers: { accept: options.headers?.accept ?? '*/*' },
  })
  if (!response.ok) throw Object.assign(Error(`GET ${url} returned ${response.status}`), {
    code: 'E' + response.status, statusCode: response.status,
  })
  return response
}

// npm-registry-fetch listens for the Node response body's end event.
export async function fetchMetadata(uri, options) {
  if (options.method !== 'GET') throw Error('Only registry reads are supported')
  const response = await download(uri, options)
  const body = new EventEmitter()
  return {
    url: response.url, status: response.status, headers: response.headers, body,
    async json() {
      const result = await response.json()
      body.emit('end')
      return result
    },
  }
}

// Arborist supplies the tarball URL and integrity selected by pacote.
export async function extract(spec, dest, { resolved, integrity }) {
  const response = await download(resolved)
  const bytes = await response.arrayBuffer()
  const digest = createHash('sha512').update(bytes).digest('base64')
  if ('sha512-' + digest !== String(integrity)) {
    throw Object.assign(Error('Integrity check failed for ' + spec), { code: 'EINTEGRITY' })
  }

  const tar = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  for (const { header, data } of await unpackTar(tar)) {
    if (header.type === 'directory') continue
    const [root, ...parts] = header.name.split('/')
    if (root !== 'package' || !parts.length || parts.some(p => !p || p === '.' || p === '..') ||
        header.type !== 'file' || header.name.includes('\\')) {
      throw Error('Unsupported archive entry ' + header.name)
    }
    fs.writeFileSync(dest + '/' + parts.join('/'), Buffer.from(data))
  }
}
