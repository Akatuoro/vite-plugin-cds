import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

// Ship one self-contained bootstrap to an opaque-origin sandbox. It cannot
// import the playground's modules or read its origin's storage.
export function sandboxRuntime() {
  return {
    name: 'sandbox-runtime',
    resolveId(id) {
      if (id === 'virtual:node-runtime') return '\0node-runtime'
      if (id === 'virtual:sqlite-driver') return '\0sqlite-driver'
    },
    async load(id) {
      const sqlite = id === '\0sqlite-driver'
      if (!sqlite && id !== '\0node-runtime') return
      const bundle = await rolldown({
        input: fileURLToPath(new URL(sqlite ? '../../node/libs/sqlite-driver.js' : '../../node/runtime/process.js', import.meta.url)),
        platform: 'browser',
        resolve: { alias: { events: fileURLToPath(new URL('../../node/polyfills/events.js', import.meta.url)) } },
      })
      try {
        const { output } = await bundle.generate({ format: sqlite ? 'es' : 'iife', codeSplitting: false })
        for (const file of Object.keys(output[0].modules)) {
          if (!file.includes('node_modules') && file.startsWith('/')) this.addWatchFile(file)
        }
        return 'export default ' + JSON.stringify(output[0].code)
      } finally {
        await bundle.close()
      }
    },
  }
}
