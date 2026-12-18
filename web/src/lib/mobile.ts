export type SharedPost = { url: string, text: string }
const draftKey = 'refill-share'

export function discardShare() {
  try { sessionStorage.removeItem(draftKey) } catch { /* Storage may be disabled. */ }
}

export function sharedPost(): SharedPost | null {
  try {
    const raw = sessionStorage.getItem(draftKey)
    if (!raw) return null
    const { title, text, url, received } = JSON.parse(raw)
    if (!Number.isFinite(received) || Date.now() - received > 30 * 60_000) {
      discardShare()
      return null
    }
    // Android apps often put the link at the end of the caption.
    const parts = [...new Set<string>([title, text, url].filter(Boolean))]
    const link = [url, text, title].map(value => value.match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[.,;!]+$/, ''))
      .find(value => value && URL.canParse(value) && !new URL(value).username && !new URL(value).password) || ''
    return { url: link, text: parts.filter(value => value !== link).join('\n\n') }
  } catch {
    discardShare()
    return null
  }
}

type InstallPrompt = Event & { prompt(): Promise<void>, userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
let promptEvent: InstallPrompt | null = null
let installed = window.matchMedia('(display-mode: standalone)').matches
const changed = () => window.dispatchEvent(new Event('refill-install'))
export const installState = () => installed ? 'installed' : promptEvent ? 'ready' : 'manual'

export function startMobileApp() {
  window.addEventListener('beforeinstallprompt', event => {
    promptEvent = event as InstallPrompt
    changed()
  })
  window.addEventListener('appinstalled', () => { installed = true; promptEvent = null; changed() })
  if ('serviceWorker' in navigator && window.isSecureContext) {
    void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .catch(() => console.warn('Refill offline support could not start.'))
  }
}

export async function installApp() {
  const event = promptEvent
  if (!event) return
  promptEvent = null
  changed()
  await event.prompt()
  if ((await event.userChoice).outcome === 'accepted') installed = true
  changed()
}

export function supportsPush() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function pushRegistration() {
  const registration = await navigator.serviceWorker.getRegistration('/')
  if (!registration?.active) throw new Error('Refill is still starting. Reload and try again.')
  return registration
}

export async function clearLocalDevice() {
  discardShare()
  if (!supportsPush()) return
  try {
    const registration = await pushRegistration()
    const subscription = await registration.pushManager.getSubscription()
    await subscription?.unsubscribe()
    for (const notification of await registration.getNotifications()) notification.close()
  } catch { /* Signing out also deletes the server subscription. */ }
}
