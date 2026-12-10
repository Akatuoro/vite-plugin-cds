import { defineConfig } from '@playwright/test'

const baseURL = process.env.PLAYGROUND_URL || 'http://localhost:4195'
export default defineConfig({
  testDir: './playwright',
  use: { baseURL },
  webServer: process.env.PLAYGROUND_URL ? undefined : {
    url: baseURL,
    command: 'npm run start -- --port 4195 --strictPort',
    reuseExistingServer: !process.env.CI,
  },
})
