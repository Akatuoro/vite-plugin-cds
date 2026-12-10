import fs from '../../node/polyfills/fs/index.js'
import { npm } from './npm.js'

async function bundle() {
  const { rolldown } = await import('@rolldown/browser')
  const build = await rolldown({
    input: '/home/index.js',
    plugins: [{
      name: 'memory',
      resolveId: id => fs.existsSync(id) ? id : null,
      load: id => fs.readFileSync(id),
    }],
  })
  try {
    const { output } = await build.generate({ format: 'es' })
    return output[0].code
  } finally {
    await build.close()
  }
}

self.onmessage = async ({ data: { command, source } }) => {
  try {
    fs.writeFileSync('/home/index.js', source)
    if (command === 'rolldown index.js') {
      const code = await bundle()
      fs.writeFileSync('/home/bundle.js', code)
      postMessage({ text: 'Built bundle.js · ' + new Blob([code]).size + ' bytes', code })
    } else if (['npm --version', 'npm -v'].includes(command)) {
      postMessage(await npm(command.split(' ').slice(1)))
    } else if (/^npm (i|install)\b/.test(command)) {
      throw Error('Package installation is not supported yet.')
    } else {
      throw Error('Try npm --version or rolldown index.js')
    }
  } catch (error) {
    postMessage({ text: error.message, failed: true })
  }
}
