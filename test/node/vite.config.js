import { mergeConfig } from 'vite'
import { fetchOrigins } from './fetch-origins.js'
import { runtimeConfig, fetchProxy } from '../../node/runtime/vite.js'

export default mergeConfig(runtimeConfig, {
  plugins: [fetchProxy(fetchOrigins)],
  server: { headers: { 'Content-Security-Policy': "frame-ancestors http://playground.localhost:*" } },
})
