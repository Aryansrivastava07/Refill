import { PublicJobs } from './LiveLeads'
import { useEffect, useState } from 'react'
import { Aperture, Bookmark, Check, CheckCheck, CircleCheck, Clipboard, Clock3, ExternalLink, FileText, Inbox, Instagram, Layers3, Mail, MapPin, Moon, PanelTop, Plug, Send, SlidersHorizontal, Sparkles, Sun, Sunrise, UserRound } from 'lucide-react'
import { drafts, jobs, profile, readEntries, statusOf, type Job, type Status } from './demo'
import { applyRouteSeo } from './lib/seo'

import { Personal } from './Personal'
import { Dialog } from './Dialog'

const tabs = [
  { id: 'queue', title: 'Queue', icon: Inbox },
  { id: 'leads', title: 'Leads', icon: Bookmark },
  { id: 'profile', title: 'Profile & Resume', icon: UserRound },
  { id: 'integrations', title: 'Integrations', icon: Plug },
]
function route() {
  const id = location.hash.slice(1)
  if (id === 'discover') return id
  if (id.startsWith('account/') && tabs.some(tab => 'account/' + tab.id === id)) return id
  return tabs.some(tab => tab.id === id) ? id : ''
}
function stored(key: string, fallback: string) {
  try { return localStorage.getItem('refill.demo.' + key) ?? localStorage.getItem('referfill.demo.' + key) ?? localStorage.getItem('clipqueue.demo.' + key) ?? fallback } catch { return fallback }
}
function save(key: string, value: string) {
  try { localStorage.setItem('refill.demo.' + key, value) } catch { /* Continue in memory. */ }
}
function Brand() {
  return <a className="brand" href="#" aria-label="Refill home"><span className="brandmark"><Layers3 size={21}/></span>Refill</a>
}
function Company({ job }: { job: Job }) {
  return <span aria-hidden="true" className={'company c-' + job.id}>{job.company.slice(0, 1)}</span>
}
function Landing({ account }: { account: () => void }) {
  return <main className="landing">
    <section className="hero"><div className="pitch"><div className="eyebrow"><Sunrise size={17}/> Morning application workspace</div>
      <h1>Save the lead.<br/><em>Make your move.</em></h1>
      <p>Turn saved hiring Reels and ATS boards into a 60-second morning application queue, with a tailored draft for every role.</p>
      <div className="actions"><a className="button primary" href="#queue"><PanelTop/>Try Interactive Demo</a><button onClick={account}>Sign In / Create Account</button></div><small>No sign-up or API key needed for the demo.</small></div>
      <div className="poster"><div className="poster-top"><Sunrise/> Morning edition <span>09:00 IST</span></div><div className="sun-art" aria-hidden="true"><div/></div><div className="sheet"><div className="spread"><h2>Morning queue</h2><span className="badge">6 leads</span></div>{jobs.slice(0, 3).map(job => <div className="preview-row" key={job.id}><Company job={job}/><div><strong>{job.role}</strong><small>{job.company} · {job.source}</small></div><b>{job.score}%</b></div>)}</div><div className="poster-foot">Sample workspace <span>Refill / Daily</span></div></div>
    </section>
    <section className="pipeline" aria-label="How Refill works">{[
      { icon: Instagram, title: 'Capture a hiring post', text: 'Keep the role, company and apply link from a saved Reel together.' },
      { icon: SlidersHorizontal, title: 'Review your matches', text: 'See how each opportunity fits your skills and work preferences.' },
      { icon: Send, title: 'Send your next application', text: 'Review a personal pitch, copy a referral or open the company portal.' },
    ].map(({ icon: Icon, title, text }) => <article key={title}><Icon/><h3>{title}</h3><p>{text}</p></article>)}</section>
  </main>
}
function JobDetail({ job, status, change, notify }: { job: Job, status: Status, change: (s: Status) => void, notify: (s: string) => void }) {
  const [kind, setKind] = useState<'email' | 'referral'>('email')
  const draft = drafts(job)
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); notify('Draft copied.') } catch { notify('Select the draft text and copy it manually.'); if (value === draft.referral) setKind('referral') }
  }
  return <article className="detail panel"><div className="spread"><span className="eyebrow">{job.source}</span><span className="badge"><CircleCheck/> Verified open · sample</span></div>
    <div className="role-head"><Company job={job}/><div><h2>{job.role}</h2><span>{job.company}</span></div></div>
    <div className="chips"><span><MapPin/>{job.location}</span><span>{job.mode}</span><span>{job.level}</span></div>
    <p className="meta">Eligibility · India-based candidates · {job.level === 'Associate' ? '1–3' : '2–5'} years</p>
    <div className="match"><strong><Sparkles/>{job.score}% match</strong><p>{job.reason}</p></div>
    {job.excerpt && <details><summary>Parsed Reel transcript</summary><p>{job.excerpt}</p><small>Extracted skills · {job.skills.join(', ')}</small></details>}
    <div className="spread"><h3>Outreach drafts</h3><span className="muted">Sample draft</span></div>
    <div className="segments"><button aria-pressed={kind === 'email'} onClick={() => setKind('email')}>Cold email</button><button aria-pressed={kind === 'referral'} onClick={() => setKind('referral')}>Referral DM</button></div>
    <div className="draft">{kind === 'email' ? <><strong>{draft.subject}</strong><p>{draft.body}</p></> : <p>{draft.referral}</p>}</div>
    <div className="actions compact">{kind === 'email' && <><a href={draft.gmail} target="_blank" rel="noreferrer" className="button"><Mail/>Open in Gmail</a><button onClick={() => copy(draft.subject + '\n\n' + draft.body)}><Clipboard/>Copy email</button></>}<button onClick={() => copy(draft.referral)}><Clipboard/>Copy Referral DM</button></div>
    <div className="decision"><a className="button" href={job.portal} target="_blank" rel="noreferrer"><ExternalLink/>Apply on Portal</a>{status === 'Queued' ? <><button className="primary" onClick={() => change('Applied')}><Check/>Mark Applied</button><button onClick={() => change('Skipped')}>Skip</button><button onClick={() => change('Snoozed')}><Clock3/>Snooze 24h</button></> : <button onClick={() => change('Queued')}>Return to queue</button>}</div>
    <small>Demo portal links open company career pages.</small>
  </article>
}
function Profile() {
  return <div className="panel profile"><div className="role-head"><span className="avatar">AR</span><div><h2>{profile.name}</h2><p>{profile.email} · {profile.location}</p></div></div><h3>Parsed resume</h3><div className="file"><FileText/> Anika_Rao_Resume.pdf <span className="badge"><CheckCheck/> Parsed sample</span></div><h3>Experience</h3><p>{profile.experience} building frontend products · Remote or hybrid</p><h3>Target roles</h3><div className="chips">{profile.roles.map(x => <span key={x}>{x}</span>)}</div><h3>Core skills</h3><div className="chips">{profile.skills.map(x => <span key={x}>{x}</span>)}</div><h3>Selected projects</h3><ul>{profile.projects.map(x => <li key={x}>{x}</li>)}</ul></div>
}
function Integrations() {
  const [time, setTime] = useState(() => stored('time', '09:00'))
  const [enabled, setEnabled] = useState(() => stored('digest', 'on') === 'on')
  return <div className="integration-grid">{[
    { icon: Send, title: 'Telegram', desc: 'Forward a hiring Reel or post to capture it. Two sample Reels are ready to review.', action: 'View parsed Reels', href: '#leads' },
    { icon: Aperture, title: 'Gemini API key', desc: 'Personal workspaces encrypt your key on the server with AES-256-GCM. Guest drafts use sample data.', action: 'View sample drafts', href: '#queue' },
    { icon: PanelTop, title: 'Browser extension', desc: 'Review the sample candidate profile used for Greenhouse, Lever and Ashby autofill.', action: 'View profile', href: '#profile' },
  ].map(({ icon: Icon, title, desc, action, href }) => <article className="panel" key={title}><Icon/><h2>{title}</h2><p>{desc}</p><a href={href} className="textlink" onClick={() => { if (title === 'Telegram') window.dispatchEvent(new Event('show-reels')) }}>{action}</a></article>)}<article className="panel"><Sunrise/><h2>Morning digest</h2><p>Preview your daily digest preferences in this browser.</p><label><input type="checkbox" checked={enabled} onChange={e => { setEnabled(e.target.checked); save('digest', e.target.checked ? 'on' : 'off') }}/> Enable demo digest</label><label>Delivery time (IST) <input type="time" required value={time} disabled={!enabled} onChange={e => { if (e.target.value) { setTime(e.target.value); save('time', e.target.value) } }}/></label></article></div>
}
const filterOptions = { Status: ['Queued', 'Applied', 'Skipped', 'Snoozed'], Source: [...new Set(jobs.map(j => j.source))], 'Work mode': ['Remote', 'Hybrid', 'On-site'], Experience: ['Mid-level', 'Associate'] }
const defaults = { Status: '', Source: '', 'Work mode': '', Experience: '' }

export function App() {
  const [tab, setTab] = useState(route)
  const [dark, setDark] = useState(() => stored('theme', 'light') === 'dark')
  const [modal, setModal] = useState<'reset' | null>(null)
  const [entries, setEntries] = useState(readEntries)
  const [now, setNow] = useState(Date.now)
  const [selected, setSelected] = useState('')
  const [filters, setFilters] = useState(defaults)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const navigate = () => { setTab(route()); setModal(null); setNotice(''); window.scrollTo(0, 0) }
    const reels = () => setFilters({ ...defaults, Source: 'Instagram Reel' })
    window.addEventListener('hashchange', navigate); window.addEventListener('show-reels', reels)
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => { window.removeEventListener('hashchange', navigate); window.removeEventListener('show-reels', reels); clearInterval(timer) }
  }, [])
  useEffect(() => { applyRouteSeo(tab) }, [tab])
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; save('theme', dark ? 'dark' : 'light') }, [dark])
  useEffect(() => { save('queue.v1', JSON.stringify(entries)) }, [entries])
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 4000); return () => clearTimeout(timer) } }, [notice])
  const status = (job: Job) => statusOf(entries, job.id, now)
  const queued = jobs.filter(j => status(j) === 'Queued')
  const listed = tab === 'leads' ? jobs.filter(j => (!filters.Status || status(j) === filters.Status) && (!filters.Source || j.source === filters.Source) && (!filters['Work mode'] || j.mode === filters['Work mode']) && (!filters.Experience || j.level === filters.Experience)) : queued
  const current = listed.find(j => j.id === selected) ?? listed[0]
  function change(next: Status) {
    if (!current) return
    setEntries(prev => ({ ...prev, [current.id]: next === 'Snoozed' ? { status: next, until: Date.now() + 86400000 } : { status: next } }))
    setNotice(current.role + ' · ' + next)
  }
  return <><header><div className="bar"><Brand/><div className="actions">{tab && tab !== 'discover' && !tab.startsWith('account/') && <span className="badge guest">Guest demo</span>}<button className="icon" aria-label={dark ? 'Use light theme' : 'Use dark theme'} onClick={() => setDark(!dark)}>{dark ? <Sun/> : <Moon/>}</button>{!tab && <button onClick={() => location.hash = 'account/queue'}>Sign in</button>}</div></div></header>
    {!tab ? <Landing account={() => location.hash = 'account/queue'}/> : tab === 'discover' ? <PublicJobs/> : tab.startsWith('account/') ? <Personal tab={tab.slice(8)}/> : <main className="workspace"><nav aria-label="Workspace">{tabs.map(({ id, title, icon: Icon }) => <a key={id} aria-current={tab === id ? 'page' : undefined} href={'#' + id}><Icon/>{title}</a>)}</nav>
    <div className="workspace-title"><div><div className="eyebrow"><Sunrise size={16}/> Sample workspace</div><h1>{{ queue: 'Morning queue', leads: 'Saved leads', profile: 'Profile & Resume', integrations: 'Integrations' }[tab]}</h1><p>{{ queue: queued.length + ' opportunities ready to review, ranked by fit.', leads: 'Explore your captured posts and curated board listings.', profile: 'The candidate behind your matches and outreach drafts.', integrations: 'Explore capture tools and set your demo digest preferences.' }[tab]}</p></div>{tab === 'queue' && <button onClick={() => setModal('reset')}>Reset demo queue</button>}</div>
    {tab === 'profile' ? <Profile/> : tab === 'integrations' ? <Integrations/> : <>{tab === 'leads' && <div className="filters">{(Object.keys(defaults) as (keyof typeof defaults)[]).map(key => <label key={key}>{key}<select value={filters[key]} onChange={e => setFilters({ ...filters, [key]: e.target.value })}><option value="">All</option>{filterOptions[key].map(op => <option key={op}>{op}</option>)}</select></label>)}</div>}
    {current ? <div className="queue-grid"><div className="list panel"><div className="list-heading">{tab === 'queue' ? 'Up next' : 'Matching leads'} <span>{listed.length}</span></div>{listed.map(j => <button className={'job-row' + (current.id === j.id ? ' active' : '')} aria-pressed={current.id === j.id} key={j.id} onClick={() => setSelected(j.id)}><Company job={j}/><span><strong>{j.role}</strong><small>{j.company} · {tab === 'queue' ? j.source : status(j)}</small></span><b>{j.score}%</b></button>)}</div><JobDetail key={current.id} job={current} status={status(current)} change={change} notify={setNotice}/></div> : <div className="panel empty"><Inbox/><h2>{tab === 'leads' ? 'No matching leads' : 'Your queue is clear'}</h2>{tab === 'leads' ? <button onClick={() => setFilters(defaults)}>Clear filters</button> : <a href="#leads" className="button" onClick={() => setFilters(defaults)}>Review saved leads</a>}</div>}</>}</main>}
    <footer><Brand/><a className="textlink" href="#discover">Browse open roles</a><span>Social-to-application workspace</span></footer>
    {notice && <div role="status" className="toast">{notice}</div>}
    {modal === 'reset' && <Dialog title="Reset the demo queue?" close={() => setModal(null)}><p>Return all six sample leads to the morning queue and clear their application statuses.</p><div className="actions"><button onClick={() => setModal(null)}>Cancel</button><button className="primary" onClick={() => { setEntries({}); setSelected(''); setModal(null); setNotice('Sample queue restored.') }}>Restore sample queue</button></div></Dialog>}
  </>
}
