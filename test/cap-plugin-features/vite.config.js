import { join, resolve } from 'node:path'
import { readdirSync } from 'node:fs';
import { defineConfig } from 'vite'
import { cap, node, cds } from '../../index.js';
import { injectPagesList, injectScripts } from './lib/plugins.js';
import dir from './lib/dir.js'
const { __dirname } = dir(import.meta.url)


export function createConfig({ root, build, worker } = {}) {

  const pages = readdirSync(join(__dirname, 'pages')).filter(name => name.endsWith('.html') && !name.endsWith('index.html'))

  const config = defineConfig({
    plugins: [ node(), cap(), cds(), injectPagesList(pages), injectScripts({ root: join(__dirname, 'pages'), pages, worker: true }), ],
    worker: {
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
