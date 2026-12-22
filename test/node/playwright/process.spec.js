import { expect, run, editorTest as test } from './registry.js'

test('forked Node processes share file changes and exchange IPC messages', async ({ page }) => {
  await run(page, 'mkdir work')
  await run(page, `echo 'const fs = require("node:fs");
    process.on("message", value => {
      fs.writeFileSync("result.txt", value);
      process.send([process.argv[2], process.env.LABEL, process.pid, process.ppid])
    })' > work/child.cjs`.replaceAll('\n', ' '))
  const parent = `
    const { fork } = require('node:child_process')
    const fs = require('node:fs')
    const ac = new AbortController()
    const files = fs.promises.watch('work', { signal: ac.signal })
    const child = fork('./child.cjs', ['argument'], { cwd: 'work', env: { LABEL: 'label' } })
    child.on('spawn', () => child.send('shared'))
    child.on('message', async ([arg, label, pid, ppid]) => {
      const { value } = await files.next()
      console.log(arg, label, pid === child.pid, ppid === process.pid)
      console.log(value.eventType, value.filename, fs.readFileSync('work/result.txt', 'utf8'))
      ac.abort()
      try { await files.next() } catch (error) { console.log(error.name) }
      child.kill()
    })
    child.on('exit', (code, signal) => console.log('exited', signal))
  `
  await page.getByLabel('Source code').fill(parent)
  await run(page, 'node index.js')
  const result = page.getByRole('log')
  await expect(result).toContainText('argument label true true')
  await expect(result).toContainText('rename result.txt shared')
  await expect(result).toContainText('AbortError')
  await expect(result).toContainText('exited SIGTERM')
})

test('a standalone recursive watcher survives the command and can be stopped', async ({ page }) => {
  await run(page, 'mkdir nested')
  await page.getByLabel('Source code').fill(`
    require('node:fs').watch('.', { recursive: true }, (event, name) => console.log(event, name))
  `)
  const result = await run(page, 'node index.js')
  await expect(result).toContainText('watching files')
  const pid = (await result.innerText()).match(/PID (\d+)/)[1]
  await run(page, 'echo first > nested/file')
  await expect(page.getByRole('log')).toContainText('rename nested/file')
  await run(page, 'echo second > nested/file')
  await expect(page.getByRole('log')).toContainText('change nested/file')
  await expect(await run(page, 'kill ' + pid)).toContainText('Stopped process')
})

test('disconnecting IPC lets a child exit without a signal', async ({ page }) => {
  await run(page, `echo 'process.on("message", value => process.send(value))' > echo.cjs`)
  await page.getByLabel('Source code').fill(`
    const child = require('child_process').fork('echo.cjs')
    child.on('message', value => { console.log(value); child.disconnect() })
    child.on('exit', (code, signal) => console.log('clean exit', code, signal))
    child.send('ping')
  `)
  await run(page, 'node index.js')
  await expect(page.getByRole('log')).toContainText('clean exit 0 null')
})

test('a plain watcher can schedule a child server on an unreferenced timer', async ({ page }) => {
  await run(page, `echo 'require("http").createServer((req,res)=>res.end("child")).listen(4789)' > child.cjs`)
  await page.getByLabel('Source code').fill(`
    require('fs').watch('.', () => {})
    setTimeout(() => require('child_process').fork('child.cjs'), 50).unref()
  `)
  await expect(await run(page, 'node index.js')).toContainText('listening on 4789')
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('child')
})

test('timer references control whether a job stays alive', async ({ page }) => {
  const editor = page.getByLabel('Source code')
  await editor.fill("setInterval(() => {}, 60000).unref(); console.log('done')")
  await expect(await run(page, 'node index.js')).toHaveText('done')
  await editor.fill("setInterval(() => {}, 60000).unref().ref()")
  const job = await run(page, 'node index.js')
  await expect(job).toContainText('running')
  const pid = (await job.innerText()).match(/PID (\d+)/)[1]
  await expect(await run(page, 'kill ' + pid)).toContainText('Stopped process')
})

test('closed and unreferenced watchers release the job', async ({ page }) => {
  await page.getByLabel('Source code').fill(`
    const fs = require('fs')
    fs.watch('.', { persistent: false })
    fs.watch('.').unref()
    fs.watch('.').close()
    console.log('done')
  `)
  await expect(await run(page, 'node index.js')).toHaveText('done')
})

test('a child watcher keeps the job alive without a listening socket', async ({ page }) => {
  await run(page, `echo 'require("fs").watch(".", (_, file) => console.log("child saw", file))' > watch.cjs`)
  await page.getByLabel('Source code').fill("require('child_process').fork('watch.cjs')")
  const result = await run(page, 'node index.js')
  await expect(result).toContainText('watching files')
  await run(page, 'echo edit > note.txt')
  await expect(page.getByRole('log')).toContainText('child saw note.txt')
})

test('ps lists only live virtual processes, including forked children', async ({ page }) => {
  await run(page, `echo 'require("child_process").exec("ps -o pid=", (err, stdout) => {
    if (err) throw err;
    process.send(stdout.trim().split(/\\s+/).map(Number))
  }); setInterval(() => {}, 60000)' > child.cjs`.replaceAll('\n', ' '))
  await page.getByLabel('Source code').fill(`
    const child = require('child_process').fork('child.cjs')
    child.on('message', ids => console.log('listed', ids.includes(process.pid), ids.includes(child.pid)))
  `)
  const job = await run(page, 'node index.js')
  await expect(page.getByRole('log')).toContainText('listed true true')
  const pid = (await job.innerText()).match(/PID (\d+)/)[1]
  await expect(await run(page, 'ps -o pid=')).toHaveText(pid + ' ' + (+pid + 1))
  await run(page, 'kill ' + pid)
  await expect(await run(page, 'ps')).toHaveText('PID')
})

test('synchronous children use the shared shell, filesystem, stdin and process table', async ({ page }) => {
  await run(page, 'mkdir work')
  await run(page, `echo 'process.stdin.on("data", bytes => process.stdout.write(bytes)); process.stdin.on("end", () => console.error(process.cwd(), process.env.LABEL, process.argv[2], process.ppid))' > work/input.cjs`)
  await page.getByLabel('Source code').fill(`
    const { spawnSync, execSync, execFileSync } = require('node:child_process')
    const result = spawnSync(process.execPath, ['input.cjs', 'a b'], {
      cwd: 'work', env: { LABEL: 'label' }, input: Buffer.from([0, 255, 7])
    })
    console.log(result.status, result.pid > process.pid, Buffer.isBuffer(result.stdout), result.stdout.toString('hex'))
    console.log(result.stderr.toString().trim() === '/workspace/work label a b ' + process.pid)
    const text = execSync('cd work && echo "two words" > out && cat out', { encoding: 'utf8' })
    console.log(typeof text, text.trim(), require('fs').readFileSync('work/out', 'utf8').trim())
    console.log(execFileSync('node', ['-e', 'console.log(require("child_process").execSync("echo nested").toString().trim())']).toString())
    const large = spawnSync('node', ['-e', 'process.stdout.write("x".repeat(150000)); console.error("separate")'])
    console.log(large.stdout.length, large.stderr.toString().trim())
    console.log(execSync('npm root -g').toString().trim())
  `)
  const result = await run(page, 'node index.js')
  await expect(result).toContainText('0 true true 00ff07 true')
  await expect(result).toContainText('string two words two words')
  await expect(result).toContainText('nested')
  await expect(result).toContainText('150000 separate')
  await expect(result).toContainText('/usr/local/lib/node_modules')
})

test('synchronous failures preserve output and release the child', async ({ page }) => {
  await page.getByLabel('Source code').fill(`
    const { spawnSync, execSync } = require('child_process')
    try {
      execSync("node -e 'console.log(123); console.error(456); process.exit(7)'", { encoding: 'utf8' })
    } catch (e) { console.log(e.status, e.stdout.trim(), e.stderr.trim()) }
    console.log(spawnSync('missing-command').error.code)
    const big = spawnSync('echo', ['abcdef'], { maxBuffer: 3, encoding: 'utf8' })
    console.log(big.error.code, big.stdout)
    const slow = spawnSync('node', ['-e', 'setInterval(() => {}, 1000)'], { timeout: 150 })
    console.log(slow.error.code, slow.signal)
    console.log('still running')
  `)
  const result = await run(page, 'node index.js')
  await expect(result).toContainText('7 123 456')
  await expect(result).toContainText('ENOENT ENOBUFS abc ETIMEDOUT SIGKILL still running')
})

test('npm children resolve through PATH and run installs and scripts in their own cwd', async ({ page }) => {
  await run(page, 'mkdir example')
  await page.getByLabel('Source code').fill(`
    const { execSync, spawnSync, execFile } = require('node:child_process')
    const fs = require('node:fs')
    fs.writeFileSync('example/package.json', JSON.stringify({
      name: 'child-test', version: '1.2.3', scripts: { check: 'node check.js' }
    }))
    fs.writeFileSync('example/check.js', 'console.log(process.argv[2], process.cwd(), process.env.LABEL)')
    const options = { cwd: 'example', encoding: 'utf8', env: { ...process.env, LABEL: 'passed' } }
    console.log('directories', execSync('echo "$PWD" "$HOME"', options).trim())
    const npm = execSync('command -v npm', options).trim()
    console.log(npm, execSync('command -v node', options).trim())
    const hidden = spawnSync('npm', ['--version'], { env: { PATH: '/bin' } })
    console.log('hidden', hidden.error.code)
    const missing = spawnSync('npm', ['run', 'missing'], options)
    console.log('missing', missing.status, missing.stderr.includes('Missing script'))
    const install = spawnSync(npm, ['install', 'is-number@7.0.0'], options)
    console.log(install.status, install.stdout, install.stderr)
    console.log('installed', require('./example/node_modules/is-number')(42))
    const result = spawnSync('npm', ['run', '--silent', 'check', '--', 'two words'], options)
    console.log(result.status, result.stdout, result.stderr)
    execFile('npm', ['pkg', 'get', 'version'], options, (err, stdout, stderr) => {
      console.log('version', err?.message || stdout.trim(), stderr)
    })
  `)
  const result = await run(page, 'node index.js')
  await expect(result).toContainText('/opt/bin/npm /usr/local/bin/node')
  await expect(result).toContainText('directories /workspace/example /home')
  await expect(result).toContainText('hidden ENOENT')
  await expect(result).toContainText('missing 1 true')
  await expect(result).toContainText('installed true')
  await expect(result).toContainText('0 two words /workspace/example passed')
  await expect(result).toContainText('version "1.2.3"')
})

test('a server launched by an npm child reports readiness and stops with its parent', async ({ page }) => {
  await run(page, 'mkdir server')
  await page.getByLabel('Source code').fill(`
    const fs = require('fs')
    fs.writeFileSync('server/package.json', JSON.stringify({ scripts: { start: 'node server.js' } }))
    fs.writeFileSync('server/server.js', 'require("http").createServer((req, res) => res.end("ok")).listen(4123, () => console.log("script ready"))')
    require('child_process').spawn('npm', ['start'], { cwd: 'server', stdio: 'inherit' })
  `)
  const job = await run(page, 'node index.js')
  await expect(job).toContainText('script ready')
  await expect(job).toContainText('listening on 4123')
  const pid = (await job.innerText()).match(/PID (\d+)/)[1]
  await expect(await run(page, 'ps -o pid,ppid,comm')).toContainText('/opt/bin/npm')
  await run(page, 'kill ' + pid)
  await expect(await run(page, 'ps')).toHaveText('PID')
})

test('terminal npm scripts share the supervised process tree and propagate failures', async ({ page }) => {
  await run(page, 'mkdir scripts && cd scripts')
  await run(page, `echo '{"scripts":{"tree":"ps -o pid,ppid,comm","nested":"npm run --silent tree","fail":"node fail.js","serve":"node serve.js"}}' > package.json`)
  await run(page, `echo 'console.error("script failed"); process.exit(7)' > fail.js`)
  await run(page, `echo 'require("http").createServer((req,res) => res.end("from npm")).listen(4132)' > serve.js`)
  const tree = await run(page, 'npm run --silent nested')
  expect((await tree.innerText()).split('/opt/bin/npm').length - 1).toBe(2)
  await expect(tree).toContainText('/bin/sh')
  const failed = await run(page, 'npm run --silent fail && echo unexpected')
  await expect(failed).toHaveClass('error')
  await expect(failed).toContainText('script failed')
  await expect(failed).not.toContainText('unexpected')
  const job = await run(page, 'npm run serve')
  await expect(job).toContainText('listening on 4132')
  const pid = (await job.innerText()).match(/PID (\d+)/)[1]
  const live = await run(page, 'ps -o pid,ppid,comm')
  await expect(live).toContainText(pid + ' 0 /opt/bin/npm')
  await expect(live).toContainText('/workspace/scripts/serve.js')
  await run(page, 'kill ' + pid)
  await expect(await run(page, 'ps')).toHaveText('PID')
})

test('Node uses its installation prefix and npm runs lifecycle scripts with default settings', async ({ page }) => {
  await expect(await run(page, 'command -v node')).toHaveText('/usr/local/bin/node')
  await expect(await run(page, 'echo changed > /usr/local/bin/node')).toContainText('EROFS')
  await page.getByLabel('Source code').fill(`
    const fs = require('node:fs')
    const { execFileSync } = require('node:child_process')
    console.log(process.execPath, process.argv[0])
    console.log(fs.existsSync('/bin/node'), fs.existsSync('/etc/npmrc'), fs.existsSync('/usr/local/etc/npmrc'))
    console.log(execFileSync(process.execPath, ['-e', 'console.log(process.execPath)'], { encoding: 'utf8' }).trim())
    fs.writeFileSync('package.json', JSON.stringify({
      name: 'lifecycle', version: '1.0.0', scripts: { postinstall: 'node installed.js' }
    }))
    fs.writeFileSync('installed.js', 'require("fs").writeFileSync("installed.txt", process.execPath)')
  `)
  await expect(await run(page, 'node index.js')).toHaveText('/usr/local/bin/node /usr/local/bin/node\nfalse false false\n/usr/local/bin/node')
  await expect(await run(page, 'npm prefix -g')).toHaveText('/usr/local')
  await expect(await run(page, 'npm install && cat installed.txt')).toContainText('/usr/local/bin/node')
})

test('a retry keeps npm in the foreground until install and audit finish', async ({ page }) => {
  const url = 'https://registry.npmjs.org/is-number'
  await page.route(url, route => route.fulfill({
    status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, json: {},
  }), { times: 1 })
  const audit = page.waitForRequest('**/__fetch/registry/-/npm/v1/security/advisories/bulk')
  const output = await run(page, 'npm install is-number@7.0.0 --fetch-retry-mintimeout=1200 && echo complete')
  await expect(output).toContainText('added 1 package')
  await expect(output).toContainText('complete')
  expect((await audit).headers()['content-encoding']).toBe('gzip')
  await expect(await run(page, 'ls ~/.npm/_logs')).toContainText('debug-0.log')
  await expect(await run(page, 'ls -a')).not.toContainText('.npm')
})

test('npm audit returns a report through the playground relay', async ({ page }) => {
  await run(page, 'npm install is-number@7.0.0')
  const result = await run(page, 'npm audit --json')
  expect(JSON.parse(await result.innerText())).toMatchObject({
    auditReportVersion: 2, metadata: { dependencies: { prod: 2 } },
  })
})
