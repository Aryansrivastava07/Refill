import { JobFacts, MatchDetails, normalizeSkillKey } from './JobFacts'
import { ExperienceSlider, emptyJobFilters, matchesJobFilters } from './JobFilters'
import { PublicJobs } from './LiveLeads'
import { useEffect, useMemo, useState } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import { MotionConfig } from 'motion/react'
import { Aperture, Check, CheckCheck, CircleCheck, Clipboard, Clock3, ExternalLink, FileText, Inbox, Mail, MapPin, PanelTop, Send, Sunrise, Trash2 } from 'lucide-react'
import { LandingPage } from './LandingPage'
import { SwipeCard } from './SwipeCard'
import { drafts, jobs as baseDemoJobs, profile, readEntries, statusOf, type Job, type Status } from './demo'
import { rank } from '../../api/src/lib/matching'
import { applyRouteSeo } from './lib/seo'

import { Personal } from './Personal'
import { Dialog } from './Dialog'
import { ReferralFinderPanel } from './ReferralFinderPanel'

import { AppHeader, tabs } from './WorkspaceNav'
import { ApiError, request } from './lib/api'
import { ToastHost, showToast } from './Toast'

// Shared links and query strings can contain private data. Report only known app routes.
function sanitizeMetric<T extends { url: string }>(event: T): T {
  return { ...event, url: event.url.split(/[?#]/, 1)[0] }
}

function route() {
  const id = location.hash.slice(1)
  if (id === 'account/insights' || id === 'account/marketplace' || id === 'account/home' || id === 'discover' || id === 'account/chat' || id === 'account/referrals' || id === 'account/missed' || id === 'account/picked' || id === 'account/social' || id === 'account/review' || id === 'account/extension') return id
  if (id.startsWith('account/') && tabs.some(tab => 'account/' + tab.id === id)) return id
  return tabs.some(tab => tab.id === id) ? id : ''
}
function stored(key: string, fallback: string) {
  try { return localStorage.getItem('refill.demo.' + key) ?? localStorage.getItem('referfill.demo.' + key) ?? localStorage.getItem('clipqueue.demo.' + key) ?? fallback } catch { return fallback }
}
function save(key: string, value: string) {
  try { localStorage.setItem('refill.demo.' + key, value) } catch { /* Continue in memory. */ }
}
function Company({ job }: { job: Job }) {
  return <span aria-hidden="true" className={'company c-' + job.id}>{job.company.slice(0, 1)}</span>
}
type Session = 'unknown' | 'guest' | 'member'
function JobDetail({ job, status, change, notify, candidateSkills, onAddSkill }: {
  job: Job
  status: Status
  change: (s: Status) => void
  notify: (s: string) => void
  candidateSkills: string[]
  onAddSkill: (skill: string) => void
}) {
  const [kind, setKind] = useState<'email' | 'referral'>('email')
  const draft = drafts(job)
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); notify('Draft copied.') } catch { notify('Select the draft text and copy it manually.'); if (value === draft.referral) setKind('referral') }
  }
  return <article className="detail"><div className="spread"><span className="stitch-cat-pill">{job.source}</span><span className="stitch-verified-pill"><CircleCheck size={13}/> Verified open · sample</span></div>
    <div className="role-head"><Company job={job}/><div><h2>{job.role}</h2><span>{job.company}</span></div></div>
    <div className="chips"><span><MapPin size={14}/>{job.location}</span><span>{job.mode}</span><span>{job.level}</span></div>
    <JobFacts skills={job.skills} candidateSkills={candidateSkills} onAddSkill={onAddSkill} matchReason={job.matchReason} experienceText={job.level + ' · ' + (job.id === 'razorpay' ? '2+ years' : job.level === 'Associate' ? '1–3 years' : '2–5 years')}
      summary={job.excerpt || job.company + ' is hiring a ' + job.role + ' in ' + job.location + ' for work involving ' + job.skills.join(', ') + '.'}/>
    <MatchDetails score={job.score} reason={job.matchReason}/>
    {job.excerpt && <details><summary>Parsed Reel transcript</summary><p>{job.excerpt}</p><small>Extracted skills · {job.skills.join(', ')}</small></details>}
    <div className="spread"><h3>Outreach drafts</h3><span className="muted">Sample draft</span></div>
    <div className="segments"><button aria-pressed={kind === 'email'} onClick={() => setKind('email')}>Cold email</button><button aria-pressed={kind === 'referral'} onClick={() => setKind('referral')}>Referral DM</button></div>
    <div className="draft">{kind === 'email' ? <><strong>{draft.subject}</strong><p>{draft.body}</p></> : <p>{draft.referral}</p>}</div>
    <div className="actions compact">{kind === 'email' && <><a href={draft.gmail} target="_blank" rel="noreferrer" className="button"><Mail/>Open in Gmail</a><button onClick={() => copy(draft.subject + '\n\n' + draft.body)}><Clipboard/>Copy email</button></>}<button onClick={() => copy(draft.referral)}><Clipboard/>Copy Referral DM</button></div>
    <ReferralFinderPanel company={job.company} role={job.role} location={job.location} personal={false} autoLoad onCopy={copy}/>
    <div className="decision"><a className="button" href={job.portal} target="_blank" rel="noreferrer"><ExternalLink/>Apply on Portal</a>{status === 'Queued' || status === 'Picked' ? <><button className="primary" onClick={() => change('Applied')}><Check/>Mark Applied</button><button onClick={() => change('Skipped')}>Skip</button><button onClick={() => change('Snoozed')}><Clock3/>Snooze 24h</button></> : <button onClick={() => change('Queued')}>Return to queue</button>}</div>
    <small>Demo portal links open company career pages.</small>
  </article>
}
function Profile({ skills }: { skills: string[] }) {
  return <div className="panel profile"><div className="role-head"><span className="avatar">AR</span><div><h2>{profile.name}</h2><p>{profile.email} · {profile.location}</p></div></div><h3>Parsed resume</h3><div className="file"><FileText/> Anika_Rao_Resume.pdf <span className="badge"><CheckCheck/> Parsed sample</span></div><h3>Experience</h3><p>{profile.experience} building frontend products · Remote or hybrid</p><h3>Target roles</h3><div className="chips">{profile.roles.map(x => <span key={x}>{x}</span>)}</div><h3>Core skills</h3><div className="chips">{skills.map(x => <span key={x}>{x}</span>)}</div><h3>Selected projects</h3><ul>{profile.projects.map(x => <li key={x}>{x}</li>)}</ul></div>
}
function Integrations() {
  const [time, setTime] = useState(() => stored('time', '09:00'))
  const [enabled, setEnabled] = useState(() => stored('digest', 'on') === 'on')
  return <div className="integration-grid">{[
    { icon: Send, title: 'Telegram', desc: 'Forward a hiring Reel or post to capture it. Two sample Reels are ready to review.', action: 'View parsed Reels', href: '#leads' },
    { icon: Aperture, title: 'Gemini API key', desc: 'Personal workspaces encrypt your key on the server with AES-256-GCM. Guest drafts use sample data.', action: 'View sample drafts', href: '#queue' },
    { icon: PanelTop, title: 'Application profile', desc: 'Review the candidate details used to prepare applications.', action: 'View profile', href: '#profile' },
  ].map(({ icon: Icon, title, desc, action, href }) => <article className="panel" key={title}><Icon/><h2>{title}</h2><p>{desc}</p><a href={href} className="textlink" onClick={() => { if (title === 'Telegram') window.dispatchEvent(new Event('show-reels')) }}>{action}</a></article>)}<article className="panel"><Sunrise/><h2>Morning digest</h2><p>Preview your daily digest preferences in this browser.</p><label><input type="checkbox" checked={enabled} onChange={e => { setEnabled(e.target.checked); save('digest', e.target.checked ? 'on' : 'off') }}/> Enable demo digest</label><label>Delivery time (IST) <input type="time" required value={time} disabled={!enabled} onChange={e => { if (e.target.value) { setTime(e.target.value); save('time', e.target.value) } }}/></label></article></div>
}
const filterOptions = { Status: ['Queued', 'Picked', 'Applied', 'Skipped', 'Snoozed'], Source: [...new Set(baseDemoJobs.map(j => j.source))], 'Work mode': ['Remote', 'Hybrid', 'On-site'], Experience: ['Mid-level', 'Associate'] }
const defaults = { Status: '', Source: '', 'Work mode': '', Experience: '' }

export function App() {
  const [tab, setTab] = useState(route)
  const [session, setSession] = useState<Session>('unknown')
  useEffect(() => {
    if (tab && tab !== 'discover') { setSession('unknown'); return }
    let revision = 0
    async function refresh() {
      const current = ++revision
      try {
        await request('auth/me')
        if (current === revision) setSession('member')
      } catch (err) {
        if (current === revision) setSession(err instanceof ApiError && err.status === 401 ? 'guest' : 'unknown')
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { revision++; window.removeEventListener('focus', refresh) }
  }, [tab])
  const [dark, setDark] = useState(() => stored('theme', 'light') === 'dark')
  const [modal, setModal] = useState<'reset' | null>(null)
  const [entries, setEntries] = useState(readEntries)
  const [now, setNow] = useState(Date.now)
  const [detailId, setDetailId] = useState('')
  const [years, setYears] = useState(-1)
  const [filters, setFilters] = useState(defaults)
  const [demoSkills, setDemoSkills] = useState<string[]>(profile.skills)
  const jobs = useMemo(() => (
    baseDemoJobs.map(job => {
      const experienceText = job.id === 'razorpay' ? '2+ years' : job.level === 'Associate' ? '1–3 years' : '2–5 years'
      const m = rank(
        { ...job, experienceLevel: 'UNKNOWN', experienceText },
        { skills: demoSkills, targetRoles: profile.roles, yearsOfExperience: 3, experienceLevel: 'MID' },
      )
      return { ...job, experienceText, score: m.matchScore, matchReason: m.matchReason }
    }).sort((a, b) => b.score - a.score)
  ), [demoSkills])
  function addDemoSkill(skill: string) {
    const clean = skill.trim()
    if (!clean) return
    setDemoSkills(prev => prev.some(s => normalizeSkillKey(s) === normalizeSkillKey(clean)) ? prev : [...prev, clean])
    showToast(`Added "${clean}" to demo profile.`, 'success')
  }
  useEffect(() => {
    const navigate = () => { setTab(route()); setModal(null); window.scrollTo(0, 0) }
    const reels = () => setFilters({ ...defaults, Source: 'Instagram Reel' })
    window.addEventListener('hashchange', navigate); window.addEventListener('show-reels', reels)
    return () => { window.removeEventListener('hashchange', navigate); window.removeEventListener('show-reels', reels) }
  }, [])
  useEffect(() => {
    if (!tabs.some(item => item.id === tab)) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [tab])
  useEffect(() => { applyRouteSeo(tab) }, [tab])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.classList.toggle('dark', dark)
    save('theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => { save('queue.v1', JSON.stringify(entries)) }, [entries])
  const status = (job: Job) => statusOf(entries, job.id, now)
  const queued = jobs.filter(j => status(j) === 'Queued')
  const applied = jobs.filter(j => status(j) === 'Applied')
  const visible = jobs.filter(j => status(j) !== 'Deleted' && matchesJobFilters({ ...j, sourceType: j.source }, { ...emptyJobFilters, years }))
  const listed = tab === 'leads'
    ? visible.filter(j => (!filters.Status || status(j) === filters.Status) && (!filters.Source || j.source === filters.Source) && (!filters['Work mode'] || j.mode === filters['Work mode']) && (!filters.Experience || j.level === filters.Experience))
    : tab === 'picked' ? visible.filter(j => status(j) === 'Picked') : tab === 'applied'
      ? applied
      : queued
  const current = listed.find(j => j.id === detailId) ?? null
  function change(next: Status) {
    if (!current) return
    setEntries(prev => ({ ...prev, [current.id]: next === 'Snoozed' ? { status: next, until: Date.now() + 86400000 } : { status: next } }))
    showToast(current.role + ' · ' + next, 'success')
  }
  const showOuterHeader = !tab || tab === 'discover' || !tab.startsWith('account/')
  const metricPath = '/' + tab
  return <MotionConfig reducedMotion="user">
    <Analytics route={metricPath} path={metricPath} beforeSend={sanitizeMetric} />
    <SpeedInsights route={metricPath} beforeSend={sanitizeMetric} />
    {showOuterHeader && (
      <AppHeader
        tab={tab}
        personal={tab === 'discover' ? session === 'member' : false}
        dark={dark}
        onToggleDark={() => setDark(!dark)}
        session={session}
      />
    )}
    {!tab ? <LandingPage session={session} /> : tab === 'discover' ? <PublicJobs personal={session !== 'guest'} /> : tab.startsWith('account/') ? <Personal tab={tab.slice(8)} dark={dark} onToggleDark={() => setDark(!dark)} session={session} /> : <main className="workspace stitch-main">
      {tab === 'queue' && listed.length > 0 ? (
        <div className="stitch-queue-toolbar">
          <span className="stitch-tag-muted">Interactive guest demo</span>
          <button type="button" className="btn-compact" onClick={() => setModal('reset')}>Reset demo queue</button>
        </div>
      ) : (
        <div className="stitch-page-head">
          <div>
            <div className="eyebrow"><Sunrise size={15} /> Sample workspace</div>
            <h1>{{ picked: 'Picked by you', queue: 'Morning queue', leads: 'Saved leads', applied: 'Applied jobs', profile: 'Profile & Resume', integrations: 'Integrations' }[tab]}</h1>
            <p className="stitch-page-sub">{{ picked: 'Jobs you chose to apply for.', queue: queued.length + ' opportunities ready to review, ranked by fit.', leads: 'Explore your captured posts and curated board listings.', applied: 'Review roles you have marked as applied in the interactive demo.', profile: 'The candidate behind your matches and outreach drafts.', integrations: 'Explore capture tools and set your demo digest preferences.' }[tab]}</p>
          </div>
          {tab === 'queue' && <button type="button" onClick={() => setModal('reset')}>Reset demo queue</button>}
        </div>
      )}
      {tab === 'profile' ? <Profile skills={demoSkills} /> : tab === 'integrations' ? <Integrations /> : <>
        {(tab === 'leads' || tab === 'picked') && <ExperienceSlider years={years} change={setYears} />}
        {tab === 'leads' && <div className="stitch-filter-bar"><div className="filters">{(Object.keys(defaults) as (keyof typeof defaults)[]).map(key => <label key={key}>{key}<select value={filters[key]} onChange={e => setFilters({ ...filters, [key]: e.target.value })}><option value="">All</option>{filterOptions[key].map(op => <option key={op}>{op}</option>)}</select></label>)}</div></div>}
        {listed.length > 0 && tab === 'queue' ? (
          <div className="stitch-queue-shell">
            <div className="stitch-queue-head">
              <h1>Morning queue</h1>
              <span className="stitch-count-pill">{listed.length} {listed.length === 1 ? 'role' : 'roles'} to review</span>
            </div>
            <div className="stitch-deck-stage">
              {listed.length > 2 && <div className="stitch-stack-layer layer-2" aria-hidden="true" />}
              {listed.length > 1 && <div className="stitch-stack-layer layer-1" aria-hidden="true" />}
              <div className="swipe-deck">
                {listed.slice(0, 2).map((j, index) => (
                  <SwipeCard
                    key={j.id}
                    active
                    behind={index > 0}
                    remaining={listed.length}
                    onDetails={() => setDetailId(j.id)}
                    onDecision={async (pick, exit) => { await exit; setEntries(prev => ({ ...prev, [j.id]: { status: pick ? 'Picked' : 'Skipped' } })) }}
                  >
                    <div className="stitch-lead-head">
                      <Company job={j} />
                      <div className="stitch-lead-title">
                        <h3>{j.role}</h3>
                        <p className="lead-company">{j.company} · {j.location}</p>
                      </div>
                      <div className="stitch-score-col">
                        <span className="stitch-match-pill">{j.score}% Match</span>
                      </div>
                    </div>
                    <p className="lead-meta-line">{j.source} · {j.mode} · {j.level}</p>
                    <ul className="skill-list compact-skills">
                      {j.skills.slice(0, 4).map((sk, n) => <li key={n}>{sk}</li>)}
                      {j.skills.length > 4 && <li className="skill-more">+{j.skills.length - 4}</li>}
                    </ul>
                    <div className="stitch-queue-snapshot">
                      <p className="lead-summary">{j.excerpt || `${j.company} is hiring a ${j.role} in ${j.location}.`}</p>
                    </div>
                  </SwipeCard>
                ))}
              </div>
            </div>
          </div>
        ) : listed.length > 0 ? (
          <div className="stitch-leads-grid">
            {listed.map((j) => {
              const s = status(j)
              return <SwipeCard key={j.id} active={false} onDecision={async (pick, exit) => { await exit; setEntries(prev => ({ ...prev, [j.id]: { status: pick ? 'Picked' : 'Skipped' } })) }}>
                <div className="stitch-lead-head">
                  <Company job={j} />
                  <div className="stitch-lead-title">
                    <h3>{j.role}</h3>
                    <p className="lead-company">{j.company} · {j.location}</p>
                  </div>
                  <div className="stitch-score-col">
                    <span className="stitch-match-pill">{j.score}% Match</span>
                    <span className="lead-state">{s}</span>
                  </div>
                </div>
                <p className="lead-meta-line">{j.source} · {j.mode} · {j.level}</p>
                <ul className="skill-list compact-skills">
                  {j.skills.slice(0, 4).map((sk, n) => <li key={n}>{sk}</li>)}
                  {j.skills.length > 4 && <li className="skill-more">+{j.skills.length - 4}</li>}
                </ul>
                <p className="lead-summary">{j.excerpt || `${j.company} is hiring a ${j.role} in ${j.location}.`}</p>
                <div className="stitch-card-footer">
                  <div className="stitch-card-footer-left">
                    <button type="button" className="btn-compact" onClick={() => setDetailId(j.id)}>Details</button>
                    {tab !== 'applied' && <button className="quick-delete" aria-label={'Delete ' + j.role + ' at ' + j.company} onClick={() => setEntries(prev => ({ ...prev, [j.id]: { status: 'Deleted' } }))}><Trash2 size={16}/></button>}
                    <a className="button btn-compact" href={j.portal} target="_blank" rel="noreferrer"><ExternalLink size={14} />Apply</a>
                  </div>
                  {s === 'Queued' || s === 'Picked'
                    ? <button type="button" className="primary btn-compact" onClick={() => { setEntries(prev => ({ ...prev, [j.id]: { status: 'Applied' } })); showToast(j.role + ' · Applied', 'success') }}><Check size={14} />Mark applied</button>
                    : <button type="button" className="btn-compact" onClick={() => { setEntries(prev => ({ ...prev, [j.id]: { status: 'Queued' } })); showToast(j.role + ' · Queued', 'success') }}>Requeue</button>}
                </div>
              </SwipeCard>
            })}
          </div>
        ) : <div className="panel empty"><Inbox /><h2>{tab === 'leads' ? 'No matching leads' : tab === 'applied' ? 'No applied jobs yet' : 'Your queue is clear'}</h2>{tab === 'leads' ? <button onClick={() => setFilters(defaults)}>Clear filters</button> : <a href="#queue" className="button" onClick={() => setFilters(defaults)}>{tab === 'applied' ? 'Review morning queue' : 'Review saved leads'}</a>}</div>}
      </>}
    </main>}
    {current && <Dialog title={current.role} subtitle={current.company + ' · ' + current.location} close={() => setDetailId('')}><div className="lead-detail-modal"><JobDetail key={current.id} job={current} status={status(current)} change={change} candidateSkills={demoSkills} onAddSkill={addDemoSkill} notify={msg => showToast(msg, 'info')} /></div></Dialog>}
    {(!tab || !tab.startsWith('account/') || session === 'member') && (
      <footer className="stitch-footer">
        <div className="stitch-footer-inner">
          <div className="stitch-footer-left">
            <span className="stitch-footer-brand">Refill</span>
            <span className="stitch-footer-dot">·</span>
            <span>Calm job outreach workspace</span>
          </div>
          <div className="footer-links">
            <a href="#discover">Browse open roles</a>
            <a href="/privacy.html">Privacy policy</a>
            <span className="stitch-footer-sources">Instagram Reels · Telegram · Curated Boards</span>
          </div>
        </div>
      </footer>
    )}
    <ToastHost />
    {modal === 'reset' && <Dialog title="Reset the demo queue?" close={() => setModal(null)}><p>Return all six sample leads to the morning queue and clear their application statuses.</p><div className="stitch-modal-footer"><button type="button" onClick={() => setModal(null)}>Cancel</button><button type="button" className="primary" onClick={() => { setEntries({}); setYears(-1); setDetailId(''); setModal(null); showToast('Sample queue restored.', 'success') }}>Restore sample queue</button></div></Dialog>}
  </MotionConfig>
}
