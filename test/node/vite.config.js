import { mergeConfig } from 'vite'
import { offlineBuild } from './offline-build.js'
import { fetchOrigins } from './fetch-origins.js'
import { sandboxConfig, fetchProxy } from '../../node/runtime/vite.js'

export default mergeConfig(sandboxConfig, {
  plugins: [fetchProxy(fetchOrigins), offlineBuild],
  server: { headers: { 'Content-Security-Policy': "frame-ancestors http://playground.localhost:*" } },
})
