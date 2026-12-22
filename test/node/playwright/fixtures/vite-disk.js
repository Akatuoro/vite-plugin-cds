import fs from '../../../../node/polyfills/fs/index.js'
import { serveFilesystem } from '../../../../node/runtime/remote-fs.js'

export function project(files, port) {
  fs.mkdirSync('/workspace/src', { recursive: true })
  for (const [file, contents] of Object.entries(files)) fs.writeFileSync(file, contents)
  serveFilesystem({}, () => {})(1, port, true)
  return fs
}

export { startVite } from '../../../../node/runtime/vite-browser/server.js'
