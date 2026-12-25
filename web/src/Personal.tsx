import { clearLocalDevice, discardShare, sharedPost, type SharedPost } from './lib/mobile'
import { Insights } from './Insights'
import { Marketplace } from './Marketplace'
import { loadGoogle } from './SiteApply'
import { WorkspaceChat } from './WorkspaceChat'
import { ReferralHistory } from './SiteApply'
import { ExtensionSetup } from './ExtensionSetup'
import { Connections } from './Connections'
import { LiveLeads, type Lead } from './LiveLeads'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { ApiError, request } from './lib/api'
import { Eye, EyeOff, FileText, Loader2, Moon, Plus, RefreshCw, Sun, Upload, Pencil } from 'lucide-react'

import { AppHeader, tabs } from './WorkspaceNav'
import { ApplyBotWidget } from './ApplyBotWidget'
import { CvBuilder } from './CvBuilder'
import { Dialog } from './Dialog'
import { showToast } from './Toast'
import './profile.css'

type Account = { serverAi?: boolean, id: string, name: string, email: string, geminiKeyLast4: string | null }
type Profile = { allowStretch?: boolean, allowAdjacentRoles?: boolean, onsiteCities?: string[], resumeFileName: string | null, updatedAt: string, parsedJson: {
  fullName: string, skills: string[], projects: string[], targetRoles: string[], email: string, phone: string, location: string,
  experienceLevel: string, yearsOfExperience: number | null, workModes: string[], linkedinUrl: string, githubUrl: string, portfolioUrl: string, rawResumeText: string,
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
type TaskFormProps = {
  submit: (form: FormData) => Promise<void>
  label: string
  busyLabel?: string
  children?: ReactNode
  done?: string
  remove?: { label: string, run: () => Promise<void> }
}

function TaskForm({ submit, label, busyLabel = 'Working…', children, done, remove }: TaskFormProps) {
  const [busy, setBusy] = useState<'submit' | 'remove' | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form, (event.nativeEvent as SubmitEvent).submitter)
    const removing = remove && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('name') === 'remove'
    setBusy(removing ? 'remove' : 'submit'); setError(''); setSuccess('')
    try {
      if (removing) await remove.run()
      else await submit(data)
      form.reset()
      if (done && !removing) {
        setSuccess(done)
        showToast(done, 'success')
      }
    } catch (e) {
      const msg = message(e)
      setError(msg)
      showToast(msg, 'error')
    } finally { setBusy(null) }
  }
  const submitButton = <button className="primary" type="submit">{busy === 'submit' ? <><Loader2 className="spin"/>{busyLabel}</> : label}</button>
  return <form className="account-form" onSubmit={run}>
    <fieldset disabled={busy !== null}>
      {children}
      {remove ? <div className="actions">
        {submitButton}
        <button className="btn-danger" name="remove" type="submit" formNoValidate>
          {busy === 'remove' && <Loader2 className="spin"/>}{remove.label}
        </button>
      </div> : submitButton}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {success && <p role="status">{success}</p>}
  </form>
}
export function AuthForm({ enter, dark, onToggleDark }: { enter: (user: Account) => void; dark?: boolean; onToggleDark?: () => void }) {
  const [register, setRegister] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const googleButton = useRef<HTMLDivElement>(null)
  const onEnter = useRef(enter)
  onEnter.current = enter
  const [credential, setCredential] = useState('')
  const [googleError, setGoogleError] = useState('')
  useEffect(() => {
    let active = true
    if (import.meta.env.VITE_GOOGLE_CLIENT_ID) void loadGoogle().then(() => {
      if (!active || !googleButton.current) return
      const id = (window as unknown as { google: { accounts: { id: { initialize: (opts: object) => void, renderButton: (el: Element, opts: object) => void } } } }).google.accounts.id
      id.initialize({ client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID, callback: async (r: { credential: string }) => {
        if (!active) return
        try { onEnter.current(await request<Account>('auth/google', 'POST', { credential: r.credential })) }
        catch (e) { if (e instanceof ApiError && e.status === 409) setCredential(r.credential); setGoogleError(message(e)) }
      } })
      id.renderButton(googleButton.current, { theme: 'outline', size: 'large' })
    }).catch(e => { if (active) setGoogleError(message(e)) })
    return () => { active = false }
  }, [])
  return (
    <div className="stitch-auth-page">
      <div className="stitch-auth-topbar">
        <a className="stitch-auth-back" href="#" onClick={discardShare}>← Back to home</a>
        {onToggleDark && (
          <button type="button" className="stitch-icon-btn" aria-label={dark ? 'Use light theme' : 'Use dark theme'} onClick={onToggleDark}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        )}
      </div>
      <div className="auth-shell">
        <motion.section
          className="auth-card"
          aria-label={register ? 'Create account' : 'Sign in'}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: [0.2, 0, 0, 1] }}
        >
          <div className="auth-head">
            <div className="stitch-auth-brandmark" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 16 16" fill="none">
                <rect x="2.5" y="2.5" width="11" height="11" rx="3" stroke="currentColor" strokeWidth="1.6" />
                <path d="M5.5 8.2L7.3 10L10.8 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <h1>{register ? 'Create account' : 'Welcome back'}</h1>
            <p>{sharedPost() ? 'Sign in to review the shared post before saving it.' : register ? 'Set up your calm workspace for morning matches, resumes, and tailored outreach.' : 'Sign in to your morning job queue and outreach workspace.'}</p>
          </div>
          <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
            {['Sign in', 'Create account'].map((label, i) => (
              <button
                type="button"
                role="tab"
                key={label}
                aria-selected={register === Boolean(i)}
                aria-pressed={register === Boolean(i)}
                onClick={() => setRegister(Boolean(i))}
              >
                {label}
              </button>
            ))}
          </div>
          <TaskForm key={String(register)} label={register ? 'Create account' : 'Sign in'} busyLabel={register ? 'Creating account…' : 'Signing in…'} submit={async data => enter(await request('auth/' + (register ? 'register' : 'login'), 'POST', Object.fromEntries(data)))}>
            {register && <label><span>Full name</span><input name="name" autoComplete="name" required maxLength={100} placeholder="Aryan Srivastava" /></label>}
            <label><span>Email</span><input type="email" name="email" autoComplete="email" maxLength={254} required placeholder="you@example.com" /></label>
            <label>
              <span>Password</span>
              <div className="stitch-password-wrap">
                <input name="password" type={showPassword ? 'text' : 'password'} required minLength={register ? 12 : 1} maxLength={256} autoComplete={register ? 'new-password' : 'current-password'} placeholder={register ? 'At least 12 characters' : 'Enter your password'} />
                <button
                  type="button"
                  className="stitch-eye-btn"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword(v => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            {register && <small>Use at least 12 characters.</small>}
          </TaskForm>
          {import.meta.env.VITE_GOOGLE_CLIENT_ID && (
            <>
              <div className="auth-divider"><span>or continue with</span></div>
              <div className="auth-google" ref={googleButton} />
            </>
          )}
          {googleError && <p className="site-apply-alert" role="status">{googleError}</p>}
          {credential && (
            <TaskForm label="Link Google account" submit={async form => enter(await request('auth/google', 'POST', { credential, password: form.get('password') }))}>
              <label><span>Confirm your Refill password</span><input type="password" name="password" required autoComplete="current-password" /></label>
            </TaskForm>
          )}
        </motion.section>
      </div>
    </div>
  )
}
function ProfileEditor({ profile, saved, close }: { profile: Profile | null, saved: (value: Profile) => void, close: () => void }) {
  const p: Profile['parsedJson'] = profile?.parsedJson ?? {
    fullName: '', email: '', phone: '', location: '', linkedinUrl: '', githubUrl: '', portfolioUrl: '',
    skills: [], projects: [], targetRoles: [], experienceLevel: 'UNKNOWN', yearsOfExperience: null, workModes: [], rawResumeText: '',
  }
  const contactFields = [
    ['fullName', 'Full name', 'text'], ['email', 'Contact email', 'email'], ['phone', 'Phone', 'tel'],
    ['location', 'Location', 'text'], ['linkedinUrl', 'LinkedIn URL', 'url'],
    ['githubUrl', 'GitHub URL', 'url'], ['portfolioUrl', 'Portfolio URL', 'url'],
  ] as const
  const lists = [['targetRoles', 'Target roles'], ['skills', 'Skills'], ['projects', 'Projects']] as const
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const value = (key: string) => String(form.get(key) ?? '').trim()
    const parsed = { ...p, experienceLevel: value('experienceLevel'), workModes: form.getAll('workModes').map(String),
      yearsOfExperience: value('yearsOfExperience') === '' ? null : Number(value('yearsOfExperience')),
      rawResumeText: String(form.get('rawResumeText') ?? '') }
    for (const [key] of contactFields) parsed[key] = value(key)
    for (const [key] of lists) {
      const text = String(form.get(key) ?? '')
      if (text !== p[key].join('\n')) parsed[key] = [...new Set(text.split('\n').map(line => line.trim()).filter(Boolean))]
    }
    setBusy(true)
    setError('')
    try {
      saved(await request<Profile>('workspace/profile', 'PUT', { parsed, updatedAt: profile?.updatedAt ?? null,
        allowStretch: form.has('allowStretch'), allowAdjacentRoles: form.has('allowAdjacentRoles'),
        onsiteCities: value('onsiteCities').split(',').map(city => city.trim()).filter(Boolean) }))
      close()
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }
  function contactInput([key,label,type]: typeof contactFields[number]) {
    return <label key={key}>{label}<input name={key} type={type} defaultValue={p[key]}/></label>
  }
  return <Dialog title={profile ? "Edit profile & resume" : "Create profile"} close={close} busy={busy}>
    <form className="profile-edit-form" onSubmit={save}>
      <div className="profile-edit-scroll">
        <fieldset disabled={busy} className="profile-edit-fields">
          <section><h3>Contact details</h3><div className="edit-columns">{contactFields.slice(0, 4).map(contactInput)}</div></section>
          <section><h3>Job preferences &amp; experience</h3>
            <div className="edit-columns">
              <label>Experience level<select name="experienceLevel" defaultValue={p.experienceLevel}>{['UNKNOWN','INTERN','FRESHER','JUNIOR','MID','SENIOR','STAFF'].map(level =>
                <option key={level} value={level}>{level === 'UNKNOWN' ? 'Unspecified' : level[0] + level.slice(1).toLowerCase()}</option>)}</select></label>
              <label>Years of experience<input type="number" name="yearsOfExperience" min={0} max={100} step={1} defaultValue={p.yearsOfExperience ?? ''}/></label>
              <label>Target roles (one per line)<textarea name="targetRoles" rows={3} defaultValue={p.targetRoles.join('\n')}/></label>
              <fieldset className="edit-modes"><legend>Accepted work modes</legend>
                {['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN'].map(mode =>
                  <label key={mode}><input type="checkbox" name="workModes" value={mode} defaultChecked={p.workModes.includes(mode)}/>{mode === 'UNKNOWN' ? 'Unspecified' : mode[0] + mode.slice(1).toLowerCase()}</label>)}
              </fieldset>
              <label>Onsite or hybrid cities (comma-separated, blank for any)<input name="onsiteCities" defaultValue={profile?.onsiteCities?.join(', ')}/></label>
              <fieldset className="edit-modes"><legend>Include in recommendations</legend>
                <label><input type="checkbox" name="allowStretch" defaultChecked={profile?.allowStretch ?? true}/>Roles requiring up to one more year</label>
                <label><input type="checkbox" name="allowAdjacentRoles" defaultChecked={profile?.allowAdjacentRoles}/>Adjacent frontend, backend or full stack roles</label>
              </fieldset>
            </div>
          </section>
          <section><h3>Skills &amp; projects</h3><div className="edit-columns">
            {lists.slice(1).map(([key,label]) => <label key={key}>{label} (one per line)<textarea name={key} rows={5} defaultValue={p[key].join('\n')}/></label>)}
          </div></section>
          <section><h3>Professional links</h3><div className="edit-links">{contactFields.slice(4).map(contactInput)}</div></section>
          <section><label>Parsed resume text<textarea name="rawResumeText" rows={7} maxLength={100000} defaultValue={p.rawResumeText}/></label></section>
        </fieldset>
      </div>
      <div className="edit-actions">
        {error && <p role="alert">{error}</p>}
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{busy && <Loader2 className="spin"/>}{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  </Dialog>
}
function Resume({ profile, update, hasKey, savedName, setSavedName }: { savedName: string | null, setSavedName: (name: string) => void, profile: Profile | null, update: (profile: Profile) => void, hasKey: boolean }) {
  const p = profile?.parsedJson
  const [editing, setEditing] = useState<Profile | "new" | null>(null)
  const [uploading, setUploading] = useState(false)
  const display = (value: string) => value && value !== 'UNKNOWN' ? value : 'Unspecified'
  const readable = (value: string) => value.charAt(0) + value.slice(1).toLowerCase()
  const links = [['LinkedIn', p?.linkedinUrl], ['GitHub', p?.githubUrl], ['Portfolio', p?.portfolioUrl]] as const
  return <div className="resume-page">
    <section className="panel resume-source" aria-label="Resume file">
      <div className="resume-heading"><span className="resume-icon"><FileText aria-hidden="true"/></span>
        <div><h2>Your resume</h2><p>{p ? profile?.resumeFileName || 'Pasted resume' : 'Upload a PDF, DOCX or TXT file, or paste your resume text.'}</p></div>
      </div>
      <div className="actions">
        {savedName && <a className="textlink" href={(import.meta.env.VITE_API_URL || '') + '/api/workspace/resume/download'}>Download {savedName}</a>}
        <button className="primary" onClick={() => setUploading(true)}><Upload/>{savedName || p ? 'Change resume' : 'Upload resume'}</button>
        {!p && <button onClick={() => setEditing('new')}><Pencil/>Create profile</button>}
      </div>
    </section>
    {p && <section className="panel candidate-sheet" aria-label="Candidate profile">
      <div className="candidate-heading"><h2>{p.fullName || 'Candidate profile'}</h2>
        <div className="actions"><CvBuilder hasKey={hasKey}/><button onClick={() => setEditing(profile)}><Pencil/>Edit profile &amp; resume</button></div></div>
      <div className="candidate-grid">
        <section><h3>Contact</h3><dl>{[['Email',p.email],['Phone',p.phone],['Location',p.location]].map(([label,value]) =>
          <div key={label}><dt>{label}</dt><dd>{display(value)}</dd></div>)}</dl></section>
        <section><h3>Job preferences &amp; experience</h3><dl>
          <div><dt>Target roles</dt><dd>{p.targetRoles.join(' · ') || 'Unspecified'}</dd></div>
          <div><dt>Work mode</dt><dd>{p.workModes.filter(mode => mode !== 'UNKNOWN').map(readable).join(' · ') || 'Unspecified'}</dd></div>
          <div><dt>Experience</dt><dd>{[p.experienceLevel !== 'UNKNOWN' && readable(p.experienceLevel), p.yearsOfExperience != null && p.yearsOfExperience + (p.yearsOfExperience === 1 ? ' year' : ' years')].filter(Boolean).join(' · ') || 'Unspecified'}</dd></div>
        </dl></section>
        <section className="candidate-wide"><h3>Skills</h3>{p.skills.length ? <ul className="skill-list">{p.skills.map((skill,i) => <li key={i}>{skill}</li>)}</ul> : <p>Unspecified</p>}</section>
        <section><h3>Projects</h3>{p.projects.length ? <ul className="project-list">{p.projects.map((project,i) => <li key={i}>{project}</li>)}</ul> : <p>Unspecified</p>}</section>
        <section><h3>Professional links</h3><dl>{links.map(([label,url]) => <div key={label}><dt>{label}</dt><dd>{url && /^https?:\/\//i.test(url)
          ? <a className="textlink" href={url} target="_blank" rel="noreferrer">{url}</a> : 'Unspecified'}</dd></div>)}</dl></section>
        <details className="candidate-wide"><summary>Parsed resume text</summary><p>{p.rawResumeText || 'Unspecified'}</p></details>
      </div>
    </section>}
    {uploading && <Dialog title={p ? 'Change resume' : 'Upload resume'} close={() => setUploading(false)}>
      <TaskForm label={hasKey ? "Save and parse resume" : "Save resume"} busyLabel="Saving resume…" submit={async data => {
        const file = data.get('file') as File
        const text = String(data.get('text'))
        if (Boolean(file.size) === Boolean(text.trim())) throw Error('Choose one file or paste resume text.')
        const payload = file.size ? { file: await upload(file) } : { text }
        if (!hasKey || data.get('action') === 'save') {
          await request('workspace/resume', 'PUT', payload)
          showToast('Resume saved.', 'success')
        } else {
          update(await request('workspace/profile', 'POST', payload))
          showToast('Resume parsed and profile saved.', 'success')
        }
        setSavedName(file.size ? file.name : 'resume.txt')
        setUploading(false)
      }}><label>PDF, DOCX or TXT · up to 4 MB<input name="file" type="file" accept=".pdf,.docx,.txt"/></label>
        <label>Or paste resume text<textarea name="text" rows={6} maxLength={100000}/></label>
        {hasKey && <button type="submit" name="action" value="save">Save resume only</button>}</TaskForm>
    </Dialog>}
    {editing && <ProfileEditor profile={editing === 'new' ? null : editing} close={() => setEditing(null)} saved={value => { update(value); showToast('Changes saved and queue matches updated.', 'success') }}/>}
  </div>
}
export function Capture({ saved, onAsyncTask, shared, cancel, expectedUserId }: {
  expectedUserId?: string
  shared?: SharedPost | null
  cancel?: () => void
  saved: (res: { warning?: string }) => Promise<void>
  onAsyncTask?: (taskId: string) => void
}) {
  return <TaskForm label="Extract and save lead" busyLabel="Saving & extracting…" submit={async data => {
    const url = String(data.get('url')).trim() || undefined
    const text = String(data.get('text')).trim() || undefined
    const file = data.get('file') as File
    if (!url && !text && !file.size) throw Error('Add a link, caption, or video.')
    const res = await request<{ id?: string; taskId?: string; status?: string; aiUsed?: boolean; warning?: string }>('workspace/leads', 'POST', { expectedUserId, url, text, file: file.size ? await upload(file) : undefined })
    if (res.taskId && res.status === 'PROCESSING') {
      onAsyncTask?.(res.taskId)
      return
    }
    await saved(res)
  }}><p>Refill reads your post or clip and searches for the matching job page, application deadline and requirements.</p><label>Reel or job URL<input name="url" type="url" defaultValue={shared?.url} maxLength={4096}/></label><label>Caption or job description<textarea name="text" defaultValue={shared?.text} rows={4} maxLength={100000}/></label><label>MP4 clip · up to 4 MB<input name="file" type="file" accept="video/mp4,.mp4"/></label>
    {shared && <button type="button" onClick={cancel}>Discard share</button>}
  </TaskForm>
}
function Keys({ account, update }: { account: Account, update: (a: Account) => void }) {
  return <article className="panel key-panel integration-card">
    <div className="integration-body">
      <h2>Gemini API key</h2>
      <p>Refill encrypts your personal key and uses it in place of the workspace key.</p>
      <p className="integration-status"><strong>{account.geminiKeyLast4 ? 'Using personal key ending in ' + account.geminiKeyLast4 : account.serverAi ? 'Using workspace Gemini key' : 'No key connected'}</strong></p>
    </div>
    <div className="integration-foot">
      <TaskForm label={account.geminiKeyLast4 ? 'Replace key' : 'Save key'} done="Key saved." remove={account.geminiKeyLast4 ? {
        label: 'Remove key',
        run: async () => {
          await request('workspace/key', 'DELETE')
          update({ ...account, geminiKeyLast4: null })
          showToast('Key removed.', 'success')
        },
      } : undefined} submit={async data => {
        const result = await request<Pick<Account, 'geminiKeyLast4'>>('workspace/key', 'PUT', { key: data.get('key') })
        update({ ...account, ...result })
      }}><label>API key<input name="key" type="password" required minLength={16} maxLength={1024} autoComplete="off"/></label></TaskForm>
    </div>
  </article>
}
const tabSubtitles: Record<string, string> = {
  insights: 'Track results, choose companies and manage follow-up reminders.',
  marketplace: 'Explore employer postings and control who can discover you.',
  queue: 'Swipe right to prepare an application, or left to skip.',
  missed: 'Unapplied openings stay here for one month after closing.',
  picked: 'Your picks, ready for applications and recruiter outreach.',
  leads: 'Curated and captured jobs matching your resume and preferences.',
  applied: 'Jobs you have marked as applied, kept for follow-ups and interview prep.',
  review: 'These jobs need more information before we can score them. Check the listing or update your profile.',
  social: 'All your captures and saved roles, including jobs outside your current preferences.',
  profile: 'Your parsed resume powers match scores, outreach drafts, and tailored CVs.',
  extension: 'Use your saved profile on external job applications in desktop Chrome.',
  integrations: 'Manage the mobile app, notifications, Telegram, Gemini, resumes and your morning digest.',
}
export function Personal({ tab, dark, onToggleDark, session }: { tab: string; dark: boolean; onToggleDark: () => void; session: 'unknown' | 'guest' | 'member' }) {
  const isLeadTab = ['home', 'queue', 'leads', 'social', 'review', 'picked', 'missed', 'applied'].includes(tab)
  const leadsPath = tab === 'queue' ? 'workspace/leads?view=morning'
    : isLeadTab && tab !== 'leads' ? 'workspace/leads?view=' + tab : 'workspace/leads'
  const [account, setAccount] = useState<Account | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [savedName, setSavedName] = useState<string | null>(null)
  const [leads, setLeads] = useState<Lead[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [capture, setCapture] = useState(false)
  const [draft, setDraft] = useState(sharedPost)
  const shared = tab === 'social' ? draft : null
  function closeCapture() {
    if (shared) { discardShare(); setDraft(null) }
    setCapture(false)
  }
  const [extractingTask, setExtractingTask] = useState('')
  const hasKey = Boolean(account?.geminiKeyLast4 || account?.serverAi)

  useEffect(() => {
    if (!extractingTask) return
    let active = true
    const poll = async () => {
      try {
        const res = await request<{ status: string; resultLeadId?: string | null; errorMessage?: string | null }>('workspace/tasks/' + extractingTask)
        if (!active) return
        if (res.status === 'COMPLETED') {
          setExtractingTask('')
          setLeads(await request<Lead[]>(leadsPath))
          showToast('Reel processed. Check Social leads or Missed for closed roles.', 'success')
        } else if (res.status === 'FAILED') {
          setExtractingTask('')
          showToast(res.errorMessage || 'Reel extraction failed.', 'error')
        }
      } catch {
        /* Retry on next poll */
      }
    }
    const timer = window.setInterval(() => { void poll() }, 3000)
    return () => { active = false; window.clearInterval(timer) }
  }, [extractingTask, leadsPath])
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setCapture(false)
    async function load() {
      try {
        const user = await request<Account>('auth/me')
        if (!active) return
        setAccount(user)
        if (tab === 'profile' || isLeadTab) {
          const [prof, leadRows, resume] = await Promise.all([
            request<Profile | null>('workspace/profile'),
            tab === 'profile' ? Promise.resolve(null) : request<Lead[]>(leadsPath),
            tab === 'profile' ? request<{name: string} | null>('workspace/resume') : Promise.resolve(null),
          ])
          if (!active) return
          setProfile(prof)
          setSavedName(resume?.name ?? null)
          if (leadRows) setLeads(leadRows)
        }
      } catch (e) {
        if (active) { if (e instanceof ApiError && e.status === 401) setAccount(null); else setError(message(e)) }
      } finally { if (active) setLoading(false) }
    }
    void load()
    return () => { active = false }
  }, [tab, reload, leadsPath])
  async function refreshMatches() {
    setRefreshing(true); setError('')
    try {
      await request('workspace/leads/refresh', 'POST')
      setLeads(await request<Lead[]>(leadsPath))
      showToast('Matches refreshed against your profile.', 'success')
    } catch (e) { showToast(message(e), 'error') }
    finally { setRefreshing(false) }
  }
  async function addProfileSkill(skill: string, leadId?: string) {
    try {
      const res = await request<{ profile: Profile; added: boolean; updatedLead: Lead | null }>(
        'workspace/profile/skills',
        'POST',
        { skill, leadId },
      )
      setProfile(res.profile)
      if (res.updatedLead) {
        setLeads(old => old.map(l => (l.jobLead.id === res.updatedLead!.jobLead.id ? res.updatedLead! : l)))
      }
      if (res.added) {
        void request<Lead[]>(leadsPath).then(setLeads).catch(() => {})
      }
      showToast(res.added ? `Added "${skill}" to your profile.` : `"${skill}" is already in your profile.`, 'success')
    } catch (e) {
      showToast(message(e), 'error')
      throw e
    }
  }
  const current = tabs.find(t => t.id === tab) || tabs[0]
  const signOut = account ? async () => { try { await request('auth/logout', 'POST'); await clearLocalDevice(); setDraft(null); setAccount(null); location.replace('/') } catch (e) { showToast(message(e), 'error') } } : undefined

  if (!loading && !error && !account) {
    return (
      <AuthForm
        enter={user => { setAccount(user); setReload(n => n + 1) }}
        dark={dark}
        onToggleDark={onToggleDark}
      />
    )
  }

  return <>
    <AppHeader
      tab={tab}
      personal
      dark={dark}
      onToggleDark={onToggleDark}
      session={account ? 'member' : session}
      userName={account?.name || account?.email}
      onSignOut={signOut}
    />
    <main className="workspace stitch-main">
      {(loading || refreshing || extractingTask) && <div className="top-loader" aria-hidden="true" />}
      {account && tab === 'queue' && leads.length > 0 ? (
        <div className="stitch-queue-toolbar">
          <button type="button" className="btn-compact" disabled={refreshing} onClick={refreshMatches}>{refreshing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{refreshing ? 'Refreshing…' : 'Refresh matches'}</button>
          <button type="button" className="primary btn-compact" onClick={() => setCapture(true)}><Plus size={14} />Add lead</button>
        </div>
      ) : account ? (
        <div className="stitch-page-head">
          <div>
            <div className="eyebrow">{account?.name || 'Personal'} workspace</div>
            <h1>{tab === 'insights' ? 'Insights' : tab === 'marketplace' ? 'Marketplace' : tab === 'home' ? 'Welcome, ' + account?.name.split(' ')[0] : tab === 'extension' ? 'Chrome extension' : tab === 'review' ? 'Needs review' : tab === 'chat' ? 'Job chat' : tab === 'referrals' ? 'Referral requests' : tab === 'missed' ? 'Missed' : tab === 'picked' ? 'Picked by you' : tab === 'queue' ? 'Morning queue' : tab === 'applied' ? 'Applied jobs' : tab === 'social' ? 'Social leads' : current.title}</h1>
            <p className="stitch-page-sub">{tabSubtitles[tab] || ''}</p>
          </div>
          {tab === 'integrations' && <a className="button extension-link" href="#account/extension">Chrome extension</a>}
          {isLeadTab && tab !== 'missed' && <div className="toolbar-actions">
            {(tab === 'picked' || tab === 'leads') && <a className="button" href="#account/missed">Missed</a>}
            {(tab === 'leads' || tab === 'queue') && <a className="button" href="#account/review">Needs review</a>}
            {tab === 'review' && <a className="button" href="#account/profile">Check profile</a>}
            {(tab === 'home' || tab === 'queue' || tab === 'leads') && <button type="button" disabled={refreshing} onClick={refreshMatches}>{refreshing ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}{refreshing ? 'Refreshing…' : 'Refresh matches'}</button>}
            {tab === 'applied' && leads.length > 0 && <button type="button" onClick={async () => {
              if (!window.confirm('Clear application history? Applied jobs will stay out of the queue.')) return
              try { await request('workspace/history/clear', 'POST'); setLeads([]) } catch (e) { showToast(message(e), 'error') }
            }}>Clear history</button>}
            <button type="button" className="primary" onClick={() => setCapture(true)}><Plus size={15} />Add lead</button>
          </div>}
        </div>
      ) : null}
      {loading ? <section className="panel loader-card" role="status"><Loader2 size={22} className="spin" /><span>Loading workspace…</span></section> : error ? <div className="panel"><p role="alert">{error}</p><button type="button" onClick={() => setReload(n => n + 1)}>Retry</button></div> : tab === 'insights' ? <Insights/> : tab === 'marketplace' ? <Marketplace email={account!.email}/> : tab === 'chat' ? <WorkspaceChat /> : tab === 'referrals' ? <ReferralHistory /> : tab === 'extension' ? <ExtensionSetup /> : tab === 'integrations' ? <div className="integration-grid"><Keys account={account!} update={setAccount} /><Connections /></div> : <>
        {tab !== 'profile' && !hasKey && <p className="key-hint"><a className="textlink" href="#account/integrations">Connect your Gemini key</a> (or configure <code>GEMINI_API_KEY</code> in <code>.env</code>) to parse resumes, capture social leads, and build tailored CVs.</p>}
        {tab === 'profile' ? <Resume profile={profile} update={setProfile} hasKey={hasKey} savedName={savedName} setSavedName={setSavedName} /> : <>{(capture || shared) &&
          <Dialog title={shared ? 'Review shared post' : 'Add Reel or Job URL'} close={closeCapture}
            subtitle={shared ? 'Save to Social leads for ' + account?.email : undefined}>
            <Capture shared={shared} expectedUserId={account?.id} cancel={closeCapture} onAsyncTask={taskId => {
              closeCapture()
              setExtractingTask(taskId)
              showToast('Searching for the original job listing…', 'info')
            }} saved={async res => {
              closeCapture()
              showToast(res.warning ? 'Saved with basic capture: ' + res.warning : 'Lead saved to your workspace.', res.warning ? 'info' : 'success')
              setLeads(await request(leadsPath))
            }}/>
          </Dialog>}
        {extractingTask && <div className="loader-banner" role="status"><Loader2 size={16} className="spin" /><span>Reading the reel and checking job listings…</span></div>}
        <motion.div
          key={tab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        >
          <LiveLeads home={tab === 'home'} missed={tab === 'missed'} review={tab === 'review'} picked={tab === 'picked'} key={tab} social={tab === 'social'} applied={tab === 'applied'} hasKey={hasKey} candidateSkills={profile?.parsedJson?.skills} leads={leads} queue={tab === 'queue'} update={(id, status) => setLeads(old => old.map(l => l.jobLead.id === id ? { ...l, status, outcome: status === 'QUEUED' ? null : l.outcome, appliedAt: status === 'APPLIED' ? new Date().toISOString() : null } : l))} replace={updated => setLeads(old => old.map(l => l.jobLead.id === updated.jobLead.id ? updated : l))} remove={id => setLeads(old => old.filter(l => l.jobLead.id !== id))} onAddSkill={addProfileSkill} />
        </motion.div></>}
      </>}
      {account && <ApplyBotWidget jobs={leads.map(l => ({ id: l.jobLead.id, role: l.jobLead.role, company: l.jobLead.company, summary: l.jobLead.summary }))} />}
    </main>
  </>
}
