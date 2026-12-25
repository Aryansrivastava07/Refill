import { useEffect, useState } from 'react'
import { clearLocalDevice } from './lib/mobile'
import { MobileSettings } from './MobileSettings'
import { ResumeLibrary } from './SiteApply'
import { Loader2 } from 'lucide-react'
import { request } from './lib/api'
import { showToast } from './Toast'

type Settings = {
  telegramLinked: boolean
  digestEnabled: boolean
  digestTimeIst: string
  botUsername: string
  telegramConfigured?: boolean
  telegramMode?: 'polling' | 'webhook' | 'unconfigured'
}

export function Connections() {
  const [settings, setSettings] = useState<Settings>()
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const path = 'workspace/integrations'
  async function refresh() { setSettings(await request<Settings>(path)) }
  useEffect(() => { void refresh().catch(e => { setMessage(e.message); showToast(e.message, 'error') }) }, [])
  async function run(action: () => Promise<void>) {
    setPending(true); setMessage('')
    try { await action(); await refresh() } catch (e) { const msg = e instanceof Error ? e.message : 'Request failed.'; setMessage(msg); showToast(msg, 'error') }
    finally { setPending(false) }
  }
  if (!settings) return <section className="panel loader-card" role="status">{!message && <Loader2 size={20} className="spin"/>}<span>{message || 'Loading connections…'}</span>{message && <button type="button" onClick={() => run(refresh)}>Retry</button>}</section>
  return <>
    <MobileSettings digestEnabled={settings.digestEnabled} time={settings.digestTimeIst}/>
    <article className="panel integration-card">
      <div className="integration-body">
        <h2>Telegram</h2>
        <p>{settings.telegramLinked ? 'Forward hiring posts and Reel links to your linked bot chat.' : 'Link a private bot chat to capture forwarded posts and receive your digest.'}</p>
        {settings.telegramConfigured === false ? (
          <p className="integration-status">Set <code>TELEGRAM_BOT_TOKEN</code> in <code>.env</code> and restart the API to switch your bot from another project to Refill.</p>
        ) : (
          <p className="integration-status">
            <strong>{settings.botUsername ? '@' + settings.botUsername : 'Bot ready'} · {settings.telegramMode === 'polling' ? 'Local polling active' : 'Webhook active'}</strong>
          </p>
        )}
        {code && !settings.telegramLinked && <p className="integration-status">Send <strong>{code}</strong> to {settings.botUsername ? <a className="textlink" href={'https://t.me/' + settings.botUsername} target="_blank" rel="noreferrer">@{settings.botUsername}</a> : 'your Refill bot'} within 10 minutes.</p>}
      </div>
      <div className="integration-foot actions">
        {settings.telegramLinked ? (
          <>
            <button type="button" disabled={pending} onClick={() => run(async () => { await request(path + '/telegram/claim', 'POST'); showToast('Bot webhook cleared/updated for Refill.', 'success') })}>{pending && <Loader2 className="spin"/>}Claim bot for Refill</button>
            <button type="button" disabled={pending} onClick={() => run(async () => { await request(path + '/telegram', 'DELETE'); setCode(''); showToast('Telegram disconnected.', 'info') })}>{pending && <Loader2 className="spin"/>}Disconnect Telegram</button>
          </>
        ) : (
          <>
            <button type="button" className="primary" disabled={pending || settings.telegramConfigured === false} onClick={() => run(async () => { const result = await request<{ code: string }>(path + '/telegram', 'POST'); setCode(result.code); showToast('Linking code generated.', 'success') })}>{pending && <Loader2 className="spin"/>}Generate linking code</button>
            {settings.telegramConfigured !== false && <button type="button" disabled={pending} onClick={() => run(async () => { await request(path + '/telegram/claim', 'POST'); showToast('Old bot webhook retired. Forwards now route to Refill.', 'success') })}>{pending && <Loader2 className="spin"/>}Retire old webhook</button>}
            {code && <button type="button" disabled={pending} onClick={() => run(refresh)}>{pending && <Loader2 className="spin"/>}Check link</button>}
          </>
        )}
      </div>
    </article>

    <article className="panel integration-card">
      <div className="integration-body">
        <h2>Application resumes</h2>
        <p>Save up to five PDFs and choose one for each application. Each file can be up to 4 MB.</p>
      </div>
      <div className="integration-foot"><ResumeLibrary /></div>
    </article>

    <article className="panel integration-card">
      <div className="integration-body">
        <h2>Morning digest</h2>
        <p>Get alerts through linked Telegram and enabled devices. We check for due digests hourly, so delivery may be up to an hour after your chosen time.</p>
      </div>
      <form className="integration-foot digest-form" key={settings.digestTimeIst + settings.digestEnabled} onSubmit={e => { e.preventDefault(); const data = new FormData(e.currentTarget); void run(async () => { await request(path + '/digest', 'PUT', { digestEnabled: data.has('enabled'), digestTimeIst: data.get('time') }); showToast('Digest preferences saved.', 'success') }) }}>
        <label className="digest-toggle"><input type="checkbox" name="enabled" defaultChecked={settings.digestEnabled}/> Enable digest</label>
        <label className="digest-time">Delivery time (IST)<input type="time" name="time" defaultValue={settings.digestTimeIst} required/></label>
        <button type="submit" className="primary" disabled={pending}>{pending && <Loader2 className="spin"/>}Save preferences</button>
      </form>
    </article>

    <article className="panel integration-card account-data"><h2>Account data</h2>
      <button disabled={pending} onClick={()=>run(async()=>{
        const data=await request('auth/export')
        const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
        const a=document.createElement('a');a.href=url;a.download='refill-workspace.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
      })}>Download my data</button>
      <details><summary>Delete my account</summary><form className="modal-form" onSubmit={async e=>{
        e.preventDefault();const password=new FormData(e.currentTarget).get('password')
        if(!window.confirm('Permanently delete your Refill account, resumes and applications?'))return
        setPending(true);try{await request('auth/account','DELETE',{password});await clearLocalDevice();location.hash='';location.reload()}catch(e){showToast((e as Error).message,'error')}finally{setPending(false)}
      }}><label>Confirm password<input required type="password" name="password" autoComplete="current-password"/></label><button className="btn-danger" disabled={pending}>Permanently delete account</button></form></details>
    </article>
  </>
}
