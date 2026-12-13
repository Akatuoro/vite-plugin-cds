import { mergeConfig } from 'vite'
import { runtimeConfig } from '../../node/runtime/vite.js'

export default mergeConfig(runtimeConfig, {
  server: { headers: { 'Content-Security-Policy': "frame-ancestors http://playground.localhost:*" } },
})
