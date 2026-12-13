import assert from 'node:assert/strict'
import test from 'node:test'
import { promisify } from 'node:util'
import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import { resolveExecutable } from './executable.js'
import { runTrusted } from './trusted.js'

test('trusted commands share files and isolate process state', async t => {
  const cwd = '/home/trusted', env = { value: 'initial' }
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }))
  function cli({ fs, process }, console) {
    console.log(process.env.value, process.cwd())
    process.env.value = 'changed'
    fs.writeFileSync('result', process.argv[2])
    process.exit()
    assert.fail('continued after exit')
  }
  for (const arg of ['one', 'two']) {
    assert.equal((await runTrusted(cli, '/bin/test', [arg], cwd, env)).text, 'initial ' + cwd)
    assert.equal(fs.readFileSync(cwd + '/result'), arg)
  }
})

test('npm-style bin links resolve to executable files in PATH', async t => {
  const cwd = '/home/bin-links'
  const bin = cwd + '/node_modules/.bin'
  const source = cwd + '/node_modules/cli/bin.js'
  const command = bin + '/cli'
  const text = '#!/usr/bin/env node\nconsole.log("cli")\n'
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }))
  fs.writeFileSync(source, text)
  await promises.mkdir(bin, { recursive: true })
  await promises.symlink('../cli/bin.js', command, 'file')
  assert.equal(await promisify(fs.readlink)(command), '../cli/bin.js')
  assert.equal(fs.lstatSync(command).isSymbolicLink(), true)
  assert.equal(fs.statSync(command).isFile(), true)
  assert.equal(fs.readFileSync(command), text)
  assert.equal(resolveExecutable('cli', cwd, { PATH: bin }), undefined)

  await promises.chmod(command, 0o755)
  assert.equal(resolveExecutable('cli', cwd, { PATH: 'node_modules/.bin:/bin' }), source)
  assert.equal(resolveExecutable('node_modules/.bin/cli', cwd, {}), source)
  assert.equal(resolveExecutable(source, cwd, {}), source)
  assert.equal(resolveExecutable('cli', cwd, { PATH: '/bin' }), undefined)

  const handle = await promises.open(command, 'r')
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0)
  await handle.close()
  assert.equal(bytesRead, 2)
  assert.equal(buffer.toString(), '#!')
})

test('dangling and circular links can be inspected and removed', t => {
  const cwd = '/home/link-errors'
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }))
  fs.mkdirSync(cwd)
  fs.symlinkSync('missing', cwd + '/dangling')
  assert.equal(fs.existsSync(cwd + '/dangling'), false)
  assert.equal(fs.lstatSync(cwd + '/dangling').isSymbolicLink(), true)
  assert.throws(() => fs.statSync(cwd + '/dangling'), { code: 'ENOENT' })
  assert.throws(() => fs.symlinkSync('new', cwd + '/dangling'), { code: 'EEXIST' })

  fs.symlinkSync('second', cwd + '/first')
  fs.symlinkSync('first', cwd + '/second')
  assert.throws(() => fs.realpathSync(cwd + '/first'), { code: 'ELOOP' })
  assert.equal(resolveExecutable('first', cwd, { PATH: cwd }), undefined)

  fs.writeFileSync(cwd + '/dir/target', 'preserved')
  fs.symlinkSync('dir', cwd + '/directory')
  assert.equal(fs.readFileSync(cwd + '/directory/target'), 'preserved')
  assert.equal(fs.readdirSync(cwd, { withFileTypes: true }).find(file => file.name === 'directory').isSymbolicLink(), true)
  fs.renameSync(cwd + '/directory', cwd + '/renamed')
  fs.rmSync(cwd + '/renamed', { recursive: true })
  assert.equal(fs.readFileSync(cwd + '/dir/target'), 'preserved')
})
