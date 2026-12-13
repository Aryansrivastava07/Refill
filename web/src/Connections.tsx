import { useEffect, useState } from 'react'
import { request } from './lib/api'
type Settings = { telegramAvailable: boolean, telegramLinked: boolean, extensionPaired: boolean, digestEnabled: boolean, digestTimeIst: string, botUsername: string }
export function Connections() {
  const [settings, setSettings] = useState<Settings>()
  const [code, setCode] = useState('')
  const [pair, setPair] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const path = 'workspace/integrations'
  async function refresh() { setSettings(await request<Settings>(path)) }
  useEffect(() => { void refresh().catch(e => setMessage(e.message)) }, [])
  async function run(action: () => Promise<void>) {
    setPending(true); setMessage('')
    try { await action(); await refresh() } catch (e) { setMessage(e instanceof Error ? e.message : 'Request failed.') }
    finally { setPending(false) }
  }
  if (!settings) return <section className="panel"><p role="status">{message || 'Loading connections…'}</p>{message && <button onClick={() => run(refresh)}>Retry</button>}</section>
  return <><article className="panel"><h2>Telegram</h2><p>{settings.telegramLinked ? 'Forward hiring posts and Reel links to your linked bot chat.' : 'Link a private bot chat to capture forwarded posts and receive your digest.'}</p>
    {settings.telegramLinked ? <button disabled={pending} onClick={() => run(async () => { await request(path + '/telegram','DELETE'); setCode('') })}>Disconnect Telegram</button> : <>
    {settings.telegramAvailable ? <button disabled={pending} onClick={() => run(async () => { const result = await request<{code:string}>(path + '/telegram','POST'); setCode(result.code) })}>Generate linking code</button> : <p>Telegram pairing requires a bot token and webhook secret on the API server.</p>}
    {code && <p>Send <strong>{code}</strong> in a private chat within 10 minutes. {settings.botUsername && <a className="textlink" href={'https://t.me/' + settings.botUsername + '?start=' + code} target="_blank" rel="noreferrer">Open @{settings.botUsername} and press Start</a>} <button disabled={pending} onClick={() => run(refresh)}>Check link</button></p>}</>}</article>
    <article className="panel"><h2>Extension autofill</h2><p>Paste a pairing string into the Refill Chrome extension. It grants access to your profile contact fields.</p><div className="actions">
    <button disabled={pending} onClick={() => run(async () => { const {token} = await request<{token:string}>(path + '/extension','POST'); setPair(new URL(import.meta.env.VITE_API_URL || location.origin,location.href).origin + '#' + token) })}>{settings.extensionPaired ? 'Replace pairing string' : 'Pair extension'}</button>
    {settings.extensionPaired && <button disabled={pending} onClick={() => run(async () => { await request(path + '/extension','DELETE'); setPair('') })}>Revoke access</button>}</div>
    {pair && <label>Pairing string<input aria-label="Pairing string" readOnly type="password" value={pair} onFocus={e => e.target.select()}/><button onClick={() => run(async () => { await navigator.clipboard.writeText(pair); setMessage('Pairing string copied.') })}>Copy</button></label>}</article>
    <article className="panel"><h2>Morning digest</h2><p>Telegram delivers your top queued roles on the first scheduled check after your chosen time.</p>
    <form key={settings.digestTimeIst + settings.digestEnabled} onSubmit={e => { e.preventDefault(); const data = new FormData(e.currentTarget); void run(async () => { await request(path + '/digest','PUT',{digestEnabled: data.has('enabled'),digestTimeIst: data.get('time')}); setMessage('Digest preferences saved.') }) }}>
    <label><input type="checkbox" name="enabled" defaultChecked={settings.digestEnabled}/> Enable digest</label><label>Delivery time (IST)<input type="time" name="time" defaultValue={settings.digestTimeIst} required/></label><button disabled={pending}>Save preferences</button></form></article>
    {message && <p role="status">{message}</p>}</>
}
