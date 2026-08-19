import { resolve } from 'node:path'
import { version} from 'vite'
import dir from '../cap-plugin-features/lib/dir'
import { createConfig } from '../cap-plugin-features/vite.config.js';
const { __dirname } = dir(import.meta.url)

if (!version.startsWith('5')) throw new Error(`Expecting to test vite version 5, got version ${version}`)

// use pages from cap-plugin-features
const root = '../cap-plugin-features/pages'

export default createConfig({
  root,
  build: pages => ({
    target: ['chrome111', 'edge111', 'firefox114', 'safari16.4'],
    rollupOptions: {
      input: pages.map(name => resolve(__dirname, root, name)),
    }
  })
});
