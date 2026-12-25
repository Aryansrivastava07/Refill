const cacheName = 'refill-offline-v1'
const offline = '/offline.html'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.add(new Request(offline, { cache: 'reload' }))))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('refill-offline-') && name !== cacheName) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

// The POST never needs to reach the static host. Keep the content out of URLs,
// caches and analytics. A tab-local draft survives sign-in or an offline retry.
async function receiveShare(request) {
  let draft
  try {
    const form = await request.formData()
    const field = key => typeof form.get(key) === 'string' ? form.get(key).trim() : ''
    const title = field('title')
    const text = field('text')
    const url = field('url')
    if (!title && !text && !url) throw Error()
    if (title.length + text.length > 100000 || url.length > 4096) throw Error()
    draft = { title, text, url, received: Date.now() }
  } catch {
    return new Response('Share a job link or up to 100,000 characters of text with Refill.', { status: 400 })
  }

  const nonce = crypto.randomUUID()
  const content = JSON.stringify(JSON.stringify(draft)).replaceAll('<', '\\u003c')
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Opening Refill</title><p>Opening Refill…</p><script nonce="' + nonce + '">' +
    'try { sessionStorage.setItem("refill-share", ' + content + '); location.replace("/#account/social") }' +
    'catch { document.querySelector("p").textContent = "Allow site storage to open this share in Refill." }</script>'
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; frame-ancestors 'none'; base-uri 'none'",
  } })
}

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || request.mode !== 'navigate') return
  if (url.pathname === '/share-target' && request.method === 'POST') {
    event.respondWith(receiveShare(request))
  } else if (url.pathname === '/' && request.method === 'GET') {
    event.respondWith(fetch(request).catch(() => caches.match(offline)))
  }
})

self.addEventListener('push', event => {
  let type
  try { type = event.data?.json()?.type } catch { /* Legacy digest */ }
  const match = type === 'match'
  const follow = type === 'followup'
  event.waitUntil(self.registration.showNotification(follow ? 'Application follow-ups due' : match ? 'New jobs for you' : 'Your Refill queue is ready', {
    body: follow ? 'Review outstanding applications in Refill.' : 'Open Refill to review your latest matches.',
    icon: '/icon-192.png',
    tag: follow ? 'refill-followup' : match ? 'refill-match' : 'refill-morning',
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow(event.notification.tag === 'refill-followup' ? '/#account/applied' : event.notification.tag === 'refill-match' ? '/#account/home' : '/#account/queue'))
})
