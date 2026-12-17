import { createShikiPrimitive, codeToTokensBase } from '@shikijs/primitive'
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript'

const loaders = {
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  json: () => import('@shikijs/langs/json'),
  html: () => import('@shikijs/langs/html'),
  xml: () => import('@shikijs/langs/xml'),
  css: () => import('@shikijs/langs/css'),
  sql: () => import('@shikijs/langs/sql'),
  yaml: () => import('@shikijs/langs/yaml'),
  markdown: () => import('@shikijs/langs/markdown'),
}
const aliases = { js: 'javascript', cjs: 'javascript', mjs: 'javascript', ts: 'typescript', md: 'markdown', yml: 'yaml' }

const theme = {
  name: 'playground', type: 'dark', fg: '#eee8ff', bg: '#19191c',
  tokenColors: [
    { scope: 'keyword, storage, entity.name.tag', settings: { foreground: '#c3afff' } },
    { scope: 'string', settings: { foreground: '#92dabe' } },
    { scope: 'constant, variable.language', settings: { foreground: '#f3b585' } },
    { scope: 'entity.name.function, entity.name.type, support, meta.object-literal.key', settings: { foreground: '#99c6ff' } },
    { scope: 'entity.other.attribute-name, entity.name.tag.at, variable.other.property', settings: { foreground: '#eca7ce' } },
    { scope: 'comment', settings: { foreground: '#9795a6' } },
  ],
}

const highlighter = createShikiPrimitive({ engine: createJavaScriptRegexEngine(), themes: [theme], langs: [] })
const loading = new Map()

export async function highlight(name, source) {
  if (!name || !source || source.length > 150_000) return
  const extension = name.split('.').pop().toLowerCase()
  const lang = aliases[extension] ?? extension
  if (!Object.hasOwn(loaders, lang)) return
  if (!loading.has(lang)) loading.set(lang, highlighter.loadLanguage(loaders[lang]))
  await loading.get(lang)
  return codeToTokensBase(highlighter, source, { lang, theme: theme.name })
}
