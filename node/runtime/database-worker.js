import { scriptURL } from './scripts.js'

self.onmessage = async ({ data: { sqlite, bytes }, ports: [port] }) => {
  const url = scriptURL(sqlite.source)
  try {
    const { createSqliteDriver } = await import(/* @vite-ignore */ url)
    const driver = createSqliteDriver(sqlite.wasmBinary)
    await driver.initialized
    driver.openFile(bytes, port)
  } catch (error) {
    port.postMessage({ closed: true, error: error.message })
    port.close()
  } finally {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
}
