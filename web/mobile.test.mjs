// Run after building the web app with a same-origin API. No live accounts or providers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { chromium } from 'playwright'

test('mobile installation, offline share recovery and notification routing', { timeout: 35000 }, async t => {
  const app = express()
  app.use(express.static(fileURLToPath(new URL('./dist/', import.meta.url))))
  app.get('/api/auth/me', (_, res) => res.json({ id: 'qa', name: 'Test', email: 'test@example.invalid' }))
  app.get('/api/workspace/profile', (_, res) => res.json(null))
  app.get('/api/workspace/leads', (_, res) => res.json([]))
  const saves = []
  app.post('/api/workspace/leads', express.json(), (req, res) => {
    saves.push(req.body)
    res.json({ id: 'saved' })
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(7000)
  await page.goto(origin + '/#account/social')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const cdp = await context.newCDPSession(page)
  const manifest = await cdp.send('Page.getAppManifest')
  assert.deepEqual(manifest.errors, [])
  const target = JSON.parse(manifest.data).share_target
  assert.equal(target.method, 'POST')
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, [])

  const share = text => page.evaluate(({ target, text }) => {
    const form = document.createElement('form')
    Object.assign(form, { method: target.method, action: target.action, enctype: target.enctype })
    const input = document.createElement('input')
    input.name = target.params.text
    input.value = text
    form.append(input)
    document.body.append(form)
    form.submit()
  }, { target, text })
  const dialog = page.getByRole('dialog', { name: 'Review shared post' })
  await context.setOffline(true)
  await share('Hiring today https://example.invalid/jobs/1')
  await page.getByText('You’re offline').waitFor()
  await context.setOffline(false)
  await page.getByRole('button', { name: 'Try again' }).click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('[name=url]').inputValue(), 'https://example.invalid/jobs/1')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(saves.length, 0)
  await dialog.getByText('Extract and save lead').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(saves.length, 1)
  assert.equal(saves[0].expectedUserId, 'qa')
  await share('A caption </script><script>throw Error("unexpected")</script>')
  await dialog.waitFor()
  assert.match(await dialog.locator('textarea').inputValue(), /<script>/)
  await dialog.getByText('Discard share').click()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('refill-share')), null)
  assert.equal(saves.length, 1)

  const [worker] = context.serviceWorkers()
  const results = await worker.evaluate(async () => {
    const observed = {}
    self.registration.showNotification = async title => { observed.title = title }
    self.clients.openWindow = async url => { observed.url = url }
    const fire = async type => {
      const event = new Event(type)
      let pending
      event.waitUntil = promise => { pending = promise }
      event.notification = { close() {} }
      dispatchEvent(event)
      await pending
    }
    await fire('push')
    await fire('notificationclick')
    const cached = await (await caches.open((await caches.keys())[0])).keys()
    return { ...observed, cached: cached.map(r => new URL(r.url).pathname) }
  })
  assert.match(results.title, /Refill/)
  assert.equal(results.url, '/#account/queue')
  assert.deepEqual(results.cached, ['/offline.html'])
  assert.deepEqual(errors, [])
})
