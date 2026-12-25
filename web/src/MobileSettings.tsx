import { useEffect, useState } from 'react'
import { Bell, BellOff, Download, Loader2 } from 'lucide-react'
import { installApp, installState, pushRegistration, supportsPush } from './lib/mobile'
import { request } from './lib/api'
import { showToast } from './Toast'

const path = 'workspace/integrations/push'
type Device = { instant?: boolean, enabled: boolean, publicKey: string | null }
const message = (e: unknown) => e instanceof Error ? e.message : 'Please try again.'

export function MobileSettings({ digestEnabled, time }: { digestEnabled: boolean, time: string }) {
  const [install, setInstall] = useState(installState)
  const [device, setDevice] = useState<Device>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const supported = supportsPush()
  const [denied, setDenied] = useState(supported && Notification.permission === 'denied')

  useEffect(() => {
    const refresh = () => setInstall(installState())
    window.addEventListener('refill-install', refresh)
    return () => window.removeEventListener('refill-install', refresh)
  }, [])

  useEffect(() => {
    if (!supported) return
    let active = true
    async function load() {
      try {
        const config = await request<Device>(path)
        if (config.enabled) {
          const registration = await pushRegistration()
          const subscription = await registration.pushManager.getSubscription()
          if (!subscription || Notification.permission !== 'granted') {
            if (!active) return
            await request(path, 'DELETE')
            config.enabled = false
          }
        }
        if (active) { setDevice(config); setError('') }
      } catch (e) { if (active) setError(message(e)) }
    }
    void load()
    return () => { active = false }
  }, [supported, reload])

  async function toggle() {
    if (!device) return
    setBusy(true)
    setError('')
    try {
      if (device.enabled) {
        await request(path, 'DELETE')
        setDevice({ ...device, enabled: false, instant: false })
        const registration = await pushRegistration()
        await (await registration.pushManager.getSubscription())?.unsubscribe()
        showToast('Notifications turned off for this device.', 'info')
      } else if (device.publicKey) {
        const permission = await Notification.requestPermission()
        setDenied(permission === 'denied')
        if (permission !== 'granted') {
          if (permission === 'default') setError('Permission dismissed. Notifications are still off.')
          return
        }
        const { pushManager } = await pushRegistration()
        const key = Uint8Array.from(atob(device.publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
        const existing = await pushManager.getSubscription()
        const oldKey = existing?.options.applicationServerKey
        if (existing && (!oldKey || new Uint8Array(oldKey).some((n, i) => key[i] !== n))) await existing.unsubscribe()
        const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        try {
          await request(path, 'PUT', subscription.toJSON())
        } catch (e) {
          if (!existing) await subscription.unsubscribe().catch(() => false)
          throw e
        }
        setDevice({ ...device, enabled: true })
        showToast('Notifications enabled for this device.', 'success')
      }
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }

  const status = !supported ? 'Open Refill in a browser that supports notifications over HTTPS.'
    : denied ? 'Notifications are blocked. Allow them in site settings and reload.'
    : !device ? error ? '' : 'Checking notification settings…'
    : !device.publicKey ? 'Notifications haven’t been set up on this server yet.'
    : device.enabled ? digestEnabled ? 'On · First scheduled check after ' + time + ' IST. Alerts stop when this session ends.' : 'On · Choose your alerts below.'
    : 'Off · Turn on alerts to hear when your morning queue has matches.'

  return <article className="panel integration-card">
    <div className="integration-body">
      <h2>Refill on your phone</h2>
      <p>{install === 'installed' ? 'Refill is installed.' : install === 'ready' ? 'Install Refill for quick access to your queue.' : 'In Chrome on Android, open the menu and choose Add to Home screen, then Install.'}</p>
      <p>Once installed, choose Share → Refill on a job post or Reel to review it before saving.</p>
      {install === 'ready' && <button type="button" className="primary" onClick={() => void installApp().catch(e => showToast(message(e), 'error'))}><Download/>Install Refill</button>}
    </div>
    <div className="integration-foot device-alerts">
      <strong>Notifications on this device</strong>
      <p role="status">{status}</p>
      {device?.enabled && <label className="digest-toggle">
        <input type="checkbox" disabled={busy} checked={!!device.instant} onChange={async e => {
          const instant = e.target.checked
          setBusy(true)
          setError('')
          try {
            await request(path, 'PATCH', { instant })
            setDevice({ ...device, instant })
          } catch (err) { setError(message(err)) }
          finally { setBusy(false) }
        }}/>
        Instant alerts for watchlist openings and matches scoring 80% or higher
      </label>}
      {error && <p role="alert">{error}</p>}
      {!device && error && <button type="button" onClick={() => setReload(n => n + 1)}>Retry</button>}
      {device && (device.enabled || (device.publicKey && !denied)) &&
        <button type="button" disabled={busy} onClick={toggle}>
          {busy ? <Loader2 className="spin"/> : device.enabled ? <BellOff/> : <Bell/>}
          {device.enabled ? 'Turn off notifications' : 'Enable notifications'}
        </button>}
    </div>
  </article>
}
