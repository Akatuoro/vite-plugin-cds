import { editorTest as test, expect, run } from '../playwright/registry.js'

// Measure time inside the page. A Playwright click also waits for element
// stability and a protocol round trip, both large relative to these actions.
function measure(page, id) {
  return page.evaluate(async id => {
    const status = document.getElementById('status')
    const button = document.getElementById(id)
    if (button.disabled || status.dataset.state !== 'ready') throw Error('Not ready for ' + id)
    const start = performance.now()
    const done = new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (status.dataset.state === 'busy') return
        observer.disconnect()
        const notice = document.getElementById('point-notice')
        if (notice.classList.contains('error')) reject(Error(notice.textContent))
        else resolve(Math.round(performance.now() - start))
      })
      observer.observe(status, { attributes: true })
    })
    button.click()
    return done
  }, id)
}

test('checkpoint the tiny sample and switch to and from the installed React catalog', async ({ page }) => {
  test.setTimeout(180000)
  await expect(await run(page, 'npm install -g @sap/cds-dk@10.2.1', 70000)).toContainText('added')
  await run(page, 'cds init bookshop && cd bookshop && cds add nodejs,tiny-sample')
  const create = await measure(page, 'point-add')
  await run(page, 'cds add react --into catalog')
  await expect(await run(page, 'npm i', 100000)).toContainText('added')
  await expect(await run(page, 'cds w')).toContainText('Vite preview')
  const draft = await measure(page, 'point-back')
  await expect(await run(page, 'ls')).not.toContainText('node_modules')
  const restore = await measure(page, 'point-forward')
  await expect(await run(page, 'ls')).toContainText('node_modules')
  console.log('Initial timings (ms)', { create, draft, restore })
  const times = []
  for (let i = 0; i < 5; i++) {
    times.push({ back: await measure(page, 'point-back'), forward: await measure(page, 'point-forward') })
  }
  await expect(await run(page, 'pwd')).toHaveText('/workspace/bookshop')
  for (const [i, row] of times.entries()) {
    await run(page, 'echo edit' + i + ' > file.txt')
    row.create = await measure(page, 'point-add')
  }
  console.table(times)
  await expect(await run(page, 'cds w')).toContainText('Vite preview')
  await expect(page.frameLocator('iframe[title="Preview"]').locator('#webapps')).toBeVisible()
})
