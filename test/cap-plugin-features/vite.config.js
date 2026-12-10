import { join, resolve } from 'node:path'
import { readdirSync } from 'node:fs';
import { defineConfig } from 'vite'
import { cap, node, cds, dynamicRequire } from '../../index.js';
import { injectPagesList, injectScripts } from './lib/plugins.js';
import dir from './lib/dir.js'
const { __dirname } = dir(import.meta.url)


export function createConfig({ root, build, worker } = {}) {

  const pages = readdirSync(join(__dirname, 'pages')).filter(name => name.endsWith('.html'))

  const config = defineConfig({
    plugins: [
      node(),
      cap({ modules: { 'test-handler': join(__dirname, 'lib/test-handler.cjs') } }),
      dynamicRequire({ target: { 'app-handler': join(__dirname, 'lib/test-handler.cjs') } }),
      cds(),
      injectPagesList(pages),
      injectScripts({ root: join(__dirname, 'pages'), pages, worker }),
    ],
    worker: {
      format: 'es',
      plugins: () => config.plugins
    },
    build: build? build(pages) : {
      rolldownOptions: {
        input: pages.map(name => resolve(__dirname, 'pages', name)),
      },
    },
    root,
  })
  return config
}

export default createConfig({ root: './pages' });
