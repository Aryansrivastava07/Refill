import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { chromium } from 'playwright'

test('Vercel scripts load once and hash navigation reports only known routes', async t => {
  const app = express()
  app.use(express.static(fileURLToPath(new URL('./dist/', import.meta.url))))
  app.get('/api/auth/me', (_, res) => res.status(401).json({ error: 'Sign in' }))
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const scripts = []
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/_vercel/')) return route.continue()
    scripts.push(url.pathname)
    // Leave SDK events queued so this test cannot send telemetry.
    return route.fulfill({ contentType: 'application/javascript', body: '' })
  })
  await page.goto(origin + '/?query=private#queue')
  for (const hash of ['leads', 'account/profile', 'unknown-private-hash']) {
    await page.evaluate(hash => { location.hash = hash }, hash)
    await page.waitForFunction(route => window.vaq?.filter(([name]) => name === 'pageview').at(-1)?.[1].path === route,
      hash === 'unknown-private-hash' ? '/' : '/' + hash, { timeout: 5000 })
  }
  assert.deepEqual(scripts.sort(), ['/_vercel/insights/script.js', '/_vercel/speed-insights/script.js'])
  const events = await page.evaluate(() => ({
    views: window.vaq.filter(([name]) => name === 'pageview').map(([, data]) => data),
    sanitized: [window.vaq, window.siq].map(queue => queue.find(([name]) => name === 'beforeSend')[1]({ url: location.href }).url),
  }))
  assert.deepEqual(events.views, ['/queue', '/leads', '/account/profile', '/'].map(path => ({ path, route: path })))
  assert.deepEqual(events.sanitized, [origin + '/', origin + '/'])
})
