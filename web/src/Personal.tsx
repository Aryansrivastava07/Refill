import { Connections } from './Connections'
import { LiveLeads, type Lead } from './LiveLeads'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError, request } from './lib/api'
import { Bookmark, FileText, Inbox, Plug, UserRound, Plus } from 'lucide-react'

import { Dialog } from './Dialog'

type Account = { id: string, name: string, email: string, geminiKeyLast4: string | null }
type Profile = { resumeFileName: string | null, parsedJson: {
  fullName: string, skills: string[], projects: string[], targetRoles: string[], email: string, phone: string, location: string,
  experienceLevel: string, yearsOfExperience: number | null, workModes: string[], linkedinUrl: string, githubUrl: string, portfolioUrl: string,
} }
function message(e: unknown) { return e instanceof Error ? e.message : 'Request failed. Try again.' }
async function upload(file: File) {
  if (file.size > 4 * 1024 * 1024) throw Error('Choose a file of 4 MB or less.')
  return new Promise<{ name: string, base64: string }>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error('Unable to read this file.'))
    reader.onload = () => resolve({ name: file.name, base64: String(reader.result).split(',')[1] })
    reader.readAsDataURL(file)
  })
}
function TaskForm({ submit, label, children, done }: { submit: (form: FormData) => Promise<void>, label: string, children?: ReactNode, done?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form, (event.nativeEvent as SubmitEvent).submitter)
    setBusy(true); setError(''); setSuccess(false)
    try { await submit(data); form.reset(); setSuccess(true) }
    catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  return <form className="account-form" onSubmit={run}><fieldset disabled={busy}>{children}<button className="primary" type="submit">{busy ? 'Working…' : label}</button></fieldset>{error && <p role="alert">{error}</p>}{success && done && <p role="status">{done}</p>}</form>
}
export function AuthForm({ enter }: { enter: (user: Account) => void }) {
  const [register, setRegister] = useState(false)
  return <><div className="segments">{['Sign in', 'Create account'].map((label, i) => <button key={label} aria-pressed={register === Boolean(i)} onClick={() => setRegister(Boolean(i))}>{label}</button>)}</div>
    <TaskForm key={String(register)} label={register ? 'Create account' : 'Sign in'} submit={async data => enter(await request('auth/' + (register ? 'register' : 'login'), 'POST', Object.fromEntries(data)))}>
      {register && <label>Name<input name="name" autoComplete="name" required maxLength={100}/></label>}
      <label>Email<input type="email" name="email" autoComplete="email" maxLength={254} required/></label>
      <label>Password<input name="password" type="password" required minLength={register ? 12 : 1} maxLength={256} autoComplete={register ? 'new-password' : 'current-password'}/></label>
      {register && <small>Use at least 12 characters.</small>}
    </TaskForm></>
}
const nav = [{ id: 'queue', name: 'Queue', Icon: Inbox }, { id: 'leads', name: 'Leads', Icon: Bookmark }, { id: 'profile', name: 'Profile & Resume', Icon: UserRound }, { id: 'integrations', name: 'Integrations', Icon: Plug }]
function Resume({ profile, update, savedName, setSavedName }: { profile: Profile | null, update: (profile: Profile) => void, savedName: string | null, setSavedName: (name: string) => void }) {
  const [editing, setEditing] = useState(false)
  const p = profile?.parsedJson
  return <div className="integration-grid"><article className="panel"><FileText/><h2>Your resume</h2>
    {savedName && <p><a className="textlink" href={(import.meta.env.VITE_API_URL || '') + '/api/workspace/resume/download'}>Download {savedName}</a></p>}
    <p>Save a copy, or send it to Gemini to replace your candidate profile.</p><TaskForm label="Save and parse resume" done="Resume saved." submit={async data => {
      const file = data.get('file') as File
      const text = String(data.get('text'))
      if (Boolean(file.size) === Boolean(text.trim())) throw Error('Choose one file or paste resume text.')
      const payload = file.size ? { file: await upload(file) } : { text }
      if (data.get('action') === 'save') await request('workspace/resume', 'PUT', payload)
      else update(await request('workspace/profile', 'POST', payload))
      setSavedName(file.size ? file.name : 'resume.txt')
    }}><label>PDF, DOCX or TXT · up to 4 MB<input name="file" type="file" accept=".pdf,.docx,.txt"/></label><label>Or paste resume text<textarea name="text" rows={6} maxLength={100000}/></label><button type="submit" name="action" value="save">Save resume only</button></TaskForm></article>
    <article className="panel"><h2>{p?.fullName || 'Candidate profile'}</h2><button onClick={() => setEditing(true)}>{p ? 'Edit profile' : 'Create profile'}</button>{p && <dl>{Object.entries({
      Contact: [p.email, p.phone, p.location], Experience: [p.experienceLevel, p.yearsOfExperience == null ? '' : p.yearsOfExperience + ' years'], 'Target roles': p.targetRoles,
      Skills: p.skills, Projects: p.projects, 'Work preferences': p.workModes, Links: [p.linkedinUrl, p.githubUrl, p.portfolioUrl],
    }).map(([k, values]) => <div key={k}><dt>{k}</dt><dd>{values.filter(Boolean).join(' · ') || 'Unspecified'}</dd></div>)}</dl>}</article>
    {editing && <Dialog title="Edit candidate profile" close={() => setEditing(false)}><TaskForm label="Save profile" submit={async data => {
      const lines = (key: string) => String(data.get(key) || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      const years = data.get('yearsOfExperience')
      update(await request('workspace/profile', 'PUT', { ...Object.fromEntries(data), yearsOfExperience: years ? Number(years) : null,
        skills: lines('skills'), projects: lines('projects'), targetRoles: lines('targetRoles'), workModes: data.getAll('workModes') }))
      setEditing(false)
    }}>
      {([['fullName','Full name'],['email','Email'],['phone','Phone'],['location','Location'],['linkedinUrl','LinkedIn URL'],['githubUrl','GitHub URL'],['portfolioUrl','Portfolio URL']] as const).map(([key,label]) =>
        <label key={key}>{label}<input name={key} defaultValue={p?.[key] || ''} type={key === 'email' ? 'email' : key.endsWith('Url') ? 'url' : 'text'}/></label>)}
      <label>Experience level<select name="experienceLevel" defaultValue={p?.experienceLevel || 'UNKNOWN'}>{['UNKNOWN','INTERN','FRESHER','JUNIOR','MID','SENIOR'].map(v => <option key={v}>{v}</option>)}</select></label>
      <label>Years of experience<input name="yearsOfExperience" type="number" min="0" max="100" step="1" defaultValue={p?.yearsOfExperience ?? ''}/></label>
      {([['skills','Skills'],['projects','Projects'],['targetRoles','Target roles']] as const).map(([key,label]) =>
        <label key={key}>{label} (one per line)<textarea name={key} rows={3} defaultValue={p?.[key]?.join('\n') || ''}/></label>)}
      <fieldset><legend>Work preferences</legend>{['REMOTE','HYBRID','ONSITE','UNKNOWN'].map(mode => <label key={mode}><input type="checkbox" name="workModes" value={mode} defaultChecked={p?.workModes?.includes(mode)}/>{mode}</label>)}</fieldset>
    </TaskForm></Dialog>}</div>
}
function Capture({ saved }: { saved: () => Promise<void> }) {
  return <TaskForm label="Extract and save lead" submit={async data => {
    const url = String(data.get('url')).trim() || undefined
    const text = String(data.get('text')).trim() || undefined
    const file = data.get('file') as File
    if (!url && !text && !file.size) throw Error('Add a link, caption, or video.')
    await request('workspace/leads', 'POST', { url, text, file: file.size ? await upload(file) : undefined })
    await saved()
  }}><p>Gemini reads a public post, pasted caption, or uploaded clip. For private posts, provide the caption or clip.</p><label>Reel or job URL<input name="url" type="url" maxLength={4096}/></label><label>Caption or job description<textarea name="text" rows={4} maxLength={100000}/></label><label>MP4 clip · up to 4 MB<input name="file" type="file" accept="video/mp4,.mp4"/></label></TaskForm>
}
function Keys({ account, update }: { account: Account, update: (a: Account) => void }) {
  return <article className="panel key-panel"><h2>Gemini API key</h2><p>Your key is encrypted on the server with AES-256-GCM. Parsing sends the resume or hiring post you choose to Google Gemini using your key.</p><strong>{account.geminiKeyLast4 ? 'Saved key ending in ' + account.geminiKeyLast4 : 'No key connected'}</strong>
    <TaskForm label={account.geminiKeyLast4 ? 'Replace key' : 'Save key'} done="Key saved." submit={async data => {
      const result = await request<Pick<Account, 'geminiKeyLast4'>>('workspace/key', 'PUT', { key: data.get('key') })
      update({ ...account, ...result })
    }}><label>Google AI Studio API key<input name="key" type="password" required minLength={16} maxLength={1024} autoComplete="off"/></label></TaskForm>
    {account.geminiKeyLast4 && <TaskForm label="Remove key" submit={async () => { await request('workspace/key', 'DELETE'); update({ ...account, geminiKeyLast4: null }) }}/>}</article>
}
export function Personal({ tab }: { tab: string }) {
  const [account, setAccount] = useState<Account | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)
  const [leads, setLeads] = useState<Lead[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [capture, setCapture] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setCapture(false); setNotice('')
    async function load() {
      try {
        const user = await request<Account>('auth/me')
        if (!active) return
        setAccount(user)
        if (tab === 'profile') {
          const [value, resume] = await Promise.all([request<Profile | null>('workspace/profile'), request<{name: string} | null>('workspace/resume')])
          if (active) { setProfile(value); setSavedName(resume?.name ?? null) }
        }
        if (tab === 'queue' || tab === 'leads') { const value = await request<Lead[]>('workspace/leads'); if (active) setLeads(value) }
      } catch (e) {
        if (active) { if (e instanceof ApiError && e.status === 401) setAccount(null); else setError(message(e)) }
      } finally { if (active) setLoading(false) }
    }
    void load()
    return () => { active = false }
  }, [tab, reload])
  const current = nav.find(t => t.id === tab) || nav[0]
  return <main className="workspace"><nav aria-label="Personal workspace">{nav.map(({ id, name, Icon }) => <a key={id} aria-current={id === tab ? 'page' : undefined} href={'#account/' + id}><Icon/>{name}</a>)}</nav>
    <div className="workspace-title"><div><div className="eyebrow">{account?.name || 'Personal'} workspace</div><h1>{tab === 'queue' ? 'Morning queue' : current.name}</h1></div>{account && <button onClick={async () => { try { await request('auth/logout', 'POST'); setAccount(null); location.hash = '' } catch (e) { setError(message(e)) } }}>Sign out</button>}</div>
    {loading ? <p role="status">Loading workspace…</p> : error ? <div className="panel"><p role="alert">{error}</p><button onClick={() => setReload(n => n + 1)}>Retry</button></div> : !account ? <div className="panel key-panel"><AuthForm enter={user => { setAccount(user); setReload(n => n + 1) }}/></div> : tab === 'integrations' ? <div className="integration-grid"><Keys account={account} update={setAccount}/><Connections/></div> : <>
      {!account.geminiKeyLast4 && <p className="key-hint"><a className="textlink" href="#account/integrations">Connect your Gemini key</a> to parse resumes and capture leads.</p>}
      {tab === 'profile' ? <Resume profile={profile} update={setProfile} savedName={savedName} setSavedName={setSavedName}/> : <>{capture ? <Dialog title="Add Reel or Job URL" close={() => setCapture(false)}><Capture saved={async () => { setLeads(await request('workspace/leads')); setCapture(false); setNotice('Lead saved to your workspace.') }}/></Dialog> : <button onClick={() => setCapture(true)}><Plus/>Add Reel or Job URL</button>}
      {notice && <p role="status">{notice}</p>}<LiveLeads leads={leads} queue={tab === 'queue'} update={(id,status) => setLeads(old => old.map(l => l.jobLead.id === id ? {...l,status} : l))}/></>}
    </>}</main>
}
