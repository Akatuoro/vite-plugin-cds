import fs from '../../node/polyfills/fs/index.js'
import path from '../../node/polyfills/path.js'
import { resolveId } from '../../node/resolve.js'

// The toolkit's tiny-sample CSV backs the READ handler in this browser demo.
function seedCatalog(cds, fs) {
  const service = cds.services.CatalogService
  const file = 'db/data/CatalogService.Books.csv'
  if (!service?.entities.Books || !fs.existsSync(file)) return
  const [columns, ...records] = cds.parse.csv(fs.readFileSync(file, 'utf8'))
  const books = records.map(record => Object.fromEntries(columns.map((name, i) => [
    name, name === 'ID' ? Number(record[i]) : record[i],
  ])))
  service.prepend(() => service.on('READ', 'Books', req => {
    const { limit } = req.query.SELECT
    const start = limit?.offset?.val ?? 0
    return books.slice(start, start + (limit?.rows?.val ?? books.length)).map(book => ({ ...book }))
  }))
}

export async function cds(args, cwd, execute) {
  let manifest
  try {
    manifest = resolveId('@sap/cds-dk/package.json', path.join(cwd, 'index.js'), { kind: 'require-call', platform: 'node' })
  } catch (error) {
    if (!error.message.startsWith('Package not installed: ')) throw error
    throw Error('Run npm install @sap/cds-dk to install the CDS CLI.')
  }
  const { bin } = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  const entry = path.resolve(path.dirname(manifest), bin.cds)
  return execute({
    cwd, entry, args: args.length ? args : ['help'],
    environment: { NODE_ENV: 'development', CDS_FEATURES_LIVE_RELOAD: 'false' },
    script: `
const result = await require(process.argv[1])()
if (result?.server?.listening) {
  (${seedCatalog.toString()})(globalThis.cds, require('node:fs'))
  return result.server
}
`,
  })
}
