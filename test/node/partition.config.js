import { chromium } from '@playwright/test'
import config from './playwright.config.js'

// Playwright disables ThirdPartyStoragePartitioning in its generated feature
// list. Restore Chromium's storage defaults without changing unrelated flags.
const browser = await chromium.launch({ args: ['--enable-automation'] })
try {
  const session = await browser.newBrowserCDPSession()
  const { arguments: flags } = await session.send('Browser.getBrowserCommandLine')
  const override = flags.find(flag => flag.startsWith('--disable-features=') && flag.includes('ThirdPartyStoragePartitioning'))
  if (override) {
    const features = override.split('=')[1].split(',').filter(name => name !== 'ThirdPartyStoragePartitioning')
    config.use.launchOptions = {
      ignoreDefaultArgs: [override],
      args: ['--disable-features=' + features.join(',')],
    }
  }
} finally {
  await browser.close()
}
export default config
