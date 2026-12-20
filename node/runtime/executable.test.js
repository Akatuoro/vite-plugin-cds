import assert from 'node:assert/strict'
import test from 'node:test'
import { promisify } from 'node:util'
import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import { resolveExecutable } from './executable.js'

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
  fs.symlinkSync('loop', bin + '/loop')
  assert.equal(resolveExecutable('loop', cwd, { PATH: bin }), undefined)

  const handle = await promises.open(command, 'r')
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(2), 0, 2, 0)
  await handle.close()
  assert.equal(bytesRead, 2)
  assert.equal(buffer.toString(), '#!')
})
