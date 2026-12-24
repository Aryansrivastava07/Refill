import { useCallback, useEffect, useState } from 'react'
import { CheckCircle, Copy, Download, Link2, Puzzle } from 'lucide-react'
import { API_BASE, request } from './lib/api'
import { showToast } from './Toast'

const path = 'workspace/integrations/extension'
type Status = { hasProfile: boolean, connected: boolean, pending: boolean }
type Pairing = { code: string, expiresAt: number }

export function ExtensionSetup() {
  const [state, setState] = useState<Status>()
  const [pairing, setPairing] = useState<Pairing>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const connection = pairing ? new URL(API_BASE || '/', location.origin).origin + '/#' + pairing.code : ''

  const refresh = useCallback(async () => {
    try {
      const status = await request<Status>(path)
      setState(status)
      if (!status.pending) setPairing(undefined)
      setError('')
    } catch (e) { setError((e as Error).message) }
  }, [])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  useEffect(() => {
    if (!state?.pending) return
    const timer = window.setInterval(refresh, 4000)
    return () => window.clearInterval(timer)
  }, [state?.pending, refresh])

  async function change(revoke: boolean) {
    if (state?.connected && !window.confirm(revoke ? 'Disconnect your paired extension?' : 'Disconnect the current extension and generate a new code?')) return
    setBusy(true)
    setError('')
    try {
      if (revoke) {
        await request(path, 'DELETE')
        setPairing(undefined)
      } else {
        const next = await request<Pairing>(path, 'POST')
        setPairing(next)
      }
      await refresh()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  return <div className="extension-setup">
    <article className="panel integration-card">
      <div className="integration-body">
        <h2 className="extension-title"><Puzzle size={22}/>Install in Chrome</h2>
        <ol>
          <li>Download the ZIP and extract it to a folder you’ll keep on your laptop.</li>
          <li>Open <code>chrome://extensions</code> and turn on <strong>Developer mode</strong>.</li>
          <li>Click <strong>Load unpacked</strong> and choose the extracted folder containing <code>manifest.json</code>.</li>
          <li>Pin Refill from the Extensions menu in Chrome’s toolbar.</li>
        </ol>
      </div>
      <div className="integration-foot">
        <a className="button primary" href="/refill-extension.zip" download="refill-extension.zip"><Download size={16}/>Download extension</a>
      </div>
    </article>

    <article className="panel integration-card">
      <div className="integration-body">
        <h2 className="extension-title">{state?.connected ? <CheckCircle size={22}/> : <Link2 size={22}/>}{state?.connected ? 'Profile connected' : 'Connect your profile'}</h2>
        {!state ? <p role="status">{error || 'Checking connection…'}</p>
          : !state.hasProfile ? <p>Save your resume in <a className="textlink" href="#account/profile">Profile</a> to start filling applications.</p>
          : state.connected ? <p>Open an employer’s application form, then click the pinned Refill icon. Your profile stays connected until you revoke access or replace the code.</p>
          : <p>Generate a private code, copy it and paste it into the Refill extension. Click <strong>Connect profile</strong> and allow access to your Refill server.</p>}
        {state && error && <p role="alert">{error}</p>}
        {pairing && <label className="extension-code">Single-use code · expires at {new Date(pairing.expiresAt).toLocaleTimeString()}
          <input readOnly type="password" autoComplete="off" value={connection} onFocus={e => e.target.select()}/>
        </label>}
        {state?.pending && !pairing && <p>A code is pending. Generate another if you lost it.</p>}
      </div>
      <div className="integration-foot">
        {error && <button type="button" onClick={refresh}>Retry</button>}
        {pairing && <button className="primary" type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(connection); showToast('Pairing code copied.', 'success') }
          catch { showToast('Select the pairing code and copy it manually.', 'info') }
        }}><Copy size={16}/>Copy code</button>}
        {state?.hasProfile && !pairing && <button type="button" disabled={busy} className={state.connected ? '' : 'primary'} onClick={() => change(false)}>
          {state.connected || state.pending ? 'Generate new code' : 'Generate pairing code'}
        </button>}
        {(state?.connected || state?.pending) && <button type="button" disabled={busy} onClick={() => change(true)}>{state.connected ? 'Revoke access' : 'Cancel code'}</button>}
      </div>
    </article>
    <article className="panel integration-card" style={{ gridColumn: '1 / -1' }}>
      <div className="integration-body">
        <h2>On the application page</h2>
        <p><strong>Fill empty contact fields</strong> adds your name, email, phone, location and profile links to recognized fields. Existing answers stay in place.</p>
        <p><strong>Open question assistant</strong> lets you pick a question, draft an answer and edit it before inserting. Review the form and submit it yourself.</p>
      </div>
    </article>
  </div>
}
