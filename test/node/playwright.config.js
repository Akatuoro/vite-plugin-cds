import { defineConfig } from '@playwright/test'

const production = process.env.PLAYGROUND_BUILD === '1'
const port = production ? 4196 : 4195
const baseURL = process.env.PLAYGROUND_URL || `http://localhost:${port}`
export default defineConfig({
  testDir: './playwright',
  use: { baseURL },
  webServer: process.env.PLAYGROUND_URL ? undefined : {
    url: baseURL,
    command: production
      ? `vite build && vite preview --port ${port} --strictPort`
      : `vite --port ${port} --strictPort`,
    reuseExistingServer: !production && !process.env.CI,
  },
})
