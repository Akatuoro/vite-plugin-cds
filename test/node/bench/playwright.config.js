import { fileURLToPath } from 'node:url'
import config from '../playwright.config.js'

export default {
  ...config,
  testDir: '.',
  webServer: config.webServer && { ...config.webServer, cwd: fileURLToPath(new URL('../', import.meta.url)) },
}
