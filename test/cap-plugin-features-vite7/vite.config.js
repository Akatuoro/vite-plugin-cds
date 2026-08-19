import { resolve } from 'node:path'
import { version} from 'vite'
import dir from '../cap-plugin-features/lib/dir'
import { createConfig } from '../cap-plugin-features/vite.config.js';
const { __dirname } = dir(import.meta.url)

if (!version.startsWith('7')) throw new Error(`Expecting to test vite version 7, got version ${version}`)

// use pages from cap-plugin-features
const root = '../cap-plugin-features/pages'
export default createConfig({
  root,
  build: pages => ({
    rollupOptions: {
      input: pages.map(name => resolve(__dirname, root, name)),
    }
  })
});
