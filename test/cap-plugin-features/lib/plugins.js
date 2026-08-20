import { join } from 'node:path'
import { readFileSync } from 'node:fs';
import dir from './dir.js'
const { __dirname } = dir(import.meta.url)

export function injectPagesList(pages) {
  // build URLs relative to your root ('./pages')
  const toc = pages
    .filter((p) => p !== "index.html")
    .map((file) => ({
      file,
      title: file.replace(/\.html$/, ""),
      href: `/${file}`, // with root: './pages', this will be served at /<file>
    }));

  return {
    name: "inject-pages-list",
    transformIndexHtml(html, ctx) {
      // Only inject into index.html (not every HTML entry)
      if (!ctx.path.endsWith("/index.html") && ctx.path !== "/index.html") return html;

      return {
        html,
        tags: [
          {
            tag: "script",
            injectTo: "head",
            children: `window.__PAGES__ = ${JSON.stringify(toc)};`,
          },
        ],
      };
    },
  };
}


export function injectScripts({ root, pages, worker } = {}) {
  return {
    name: 'inject-scripts', // this name will show up in logs and errors
    enforce: 'pre',
    resolveId(source) {
      if (/\.(main|worker)\.js/.test(source)) {
        return root + source
      }
      if (source === 'virtual:cap-plugin-features:utils') {
        return join(__dirname, './utils.js')
      }
      if (source.startsWith('virtual:cds-feature:')) {
        return join(root, source.replace('virtual:cds-feature:', ''))
      }
      return null
    },
    load(id) {
      if (id.endsWith('.main.js')) {
        const name = id.split('/').at(-1).replace('.main.js', '')
        const template = readFileSync(join(__dirname, 'worker/template.main.js'), 'utf8')
        return template.replace('{{name}}', name)
      }
      if (id.includes('.worker.js')) {
        const name = id.split('/').at(-1).replace(/.worker.js.*/, '')
        const template = readFileSync(join(__dirname, 'worker/template.worker.js'), 'utf8')
        return template.replace('{{name}}', name)
      }
      return null
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (!pages.some(p => ctx.path.endsWith(p)) || ctx.path.endsWith('index.html')) return html;
        const name = ctx.path.split('/').at(-1).replace('.html', '')
        const ending = worker ? '.main.js' : '.js'
        const src = ctx.path.replace('.html', ending)

        return {
          html,
          tags: [{
            tag: "script",
            injectTo: "head",
            attrs: { src, type: 'module' }
          }],
        };
      },
    },
  };
}
