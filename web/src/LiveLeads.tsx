import { FollowUpEditor, InterviewPrep } from './Insights'
import { Dashboard, due, inFeed, stages, stageLabel, stageOf } from './Dashboard'
import { SiteApply, BatchApplications, ReferralEmail } from './SiteApply'
import { useEffect, useState, type FormEvent } from 'react'
import { motion } from 'motion/react'
import { BookmarkPlus, Check, Clipboard, Clock3, ExternalLink, Globe, Inbox, Loader2, Mail, MapPin, RefreshCw, Search, Sparkles, Trash2 } from 'lucide-react'
import { SwipeCard } from './SwipeCard'
import { CvBuilder } from './CvBuilder'
import { CareerCopilot } from './CareerCopilot'
import { Dialog } from './Dialog'
import { JobFacts, MatchDetails, matchedSkillSet, normalizeSkillKey, type Facts } from './JobFacts'
import { emptyJobFilters, JobFiltersBar, matchesJobFilters, countActiveFilters, type JobFilterState } from './JobFilters'
import { ReferralFinderPanel } from './ReferralFinderPanel'
import { request } from './lib/api'
import { showToast } from './Toast'

const dateFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

function ApplyBy({ deadline }: { deadline?: string | null }) {
  return <span className="apply-by"><Clock3 size={14} aria-hidden="true" />Apply till {deadline
    ? <time dateTime={deadline} title={new Date(deadline).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST'}>{dateFormat.format(new Date(deadline))}</time>
    : 'Not specified'}</span>
}

function useDeadlineClock(deadlines: (string | null | undefined)[]) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(tick)
  }, [])
  const next = deadlines.reduce<number>((soonest, date) => {
    const time = date ? Date.parse(date) : NaN
    return time > now ? Math.min(time, soonest) : soonest
  }, Infinity)
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1, next - Date.now())))
    return () => clearTimeout(timer)
  }, [next, now])
  return now
}

const addedFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true,
})

function AddedAt({ value }: { value?: string }) {
  if (!value || !Number.isFinite(Date.parse(value))) return null
  return <time className="lead-added" dateTime={value}>Added {addedFormat.format(new Date(value))} IST</time>
}

type Listing = Facts & {
  createdAt?: string
  recruiterEmail?: string | null
  deadline?: string | null
  id: string
  role: string
  normalizedRole?: string | null
  company: string
  location: string
  sourceType: string
  sourceUrl: string | null
  applyUrl: string
  attribution: string | null
  sharedContent?: string | null
  workMode?: string
  experienceLevel?: string
  minYearsExp?: number | null
  maxYearsExp?: number | null
  salaryMinLpa?: number | null
  salaryMaxLpa?: number | null
}

type SearchListing = Listing & {
  relevanceScore: number
  matchHighlights: string[]
  origin: 'open_jobs' | 'web_crawl'
}

type SearchResponse = {
  query: string
  intent: {
    keywords: string[]
    skills: string[]
    locations: string[]
    workModes: string[]
    experienceLevels: string[]
  }
  source: 'open_jobs' | 'web_crawl' | 'none'
  openCheckedCount: number
  crawledSources: string[]
  results: SearchListing[]
}

export type Lead = {
  followUpDays?: number
  duplicate?: { sources: string[]; applied: boolean }
  decision?: 'eligible' | 'review' | 'excluded'
  stretch?: boolean
  receipt?: {provider:string,recipient:string,reference?:string} | null
  outcome?: string | null
  emailDispatch?: string | null
  status: string
  appliedAt?: string | null
  matchScore: number
  matchReason: string | null
  coldEmailSubject: string | null
  coldEmailBody: string | null
  referralDmBody: string | null
  jobLead: Listing & {
    ownerId?: string | null
    eligibility: string | null
    deadline: string | null
    recruiterEmail: string | null
    skills: string[]
    workMode: string
    experienceLevel: string
    linkStatus: string
  }
}

function readable(value: string) {
  return value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^\w/, ch => ch.toUpperCase())
}

function needsReindex(j: Lead['jobLead']) {
  if (!j.ownerId) return false
  return (
    ['Instagram Reel', 'Forwarded Clip', 'Saved Lead'].includes(j.company) ||
    ['Saved Hiring Reel', 'Forwarded Hiring Clip', 'Saved Hiring Post'].includes(j.role) ||
    /Re-extract AI|Saved from Telegram/i.test(j.summary || '')
  )
}

function CompanyMonogram({ company }: { company: string }) {
  return <span aria-hidden="true" className="company">{(company || '?').slice(0, 1).toUpperCase()}</span>
}

function isSocialPostHref(url?: string | null): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    if (['instagram.com', 'instagr.am', 'l.instagram.com', 't.me', 'telegram.me', 'x.com', 'twitter.com', 'facebook.com', 'fb.com', 'm.facebook.com', 'fb.watch', 'tiktok.com', 'youtube.com', 'youtu.be', 'reddit.com', 'threads.net', 'threads.com'].some(d => host === d || host.endsWith('.' + d))) {
      return true
    }
    if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
      return !/(?:^|\/)jobs(?:\/|$)/i.test(u.pathname)
    }
    return false
  } catch {
    return false
  }
}

function realApplyUrl(job: Listing, expired = false): string {
  if (expired || !job.applyUrl) return ''
  if (isSocialPostHref(job.applyUrl)) return ''
  return job.applyUrl
}

function isForwardedLead(job: Listing & { ownerId?: string | null }): boolean {
  return ['TELEGRAM_POST', 'INSTAGRAM_REEL', 'LINKEDIN_URL'].includes(job.sourceType) || (Boolean(job.ownerId) && !job.attribution)
}

function Links({ job, expired = false }: { job: Listing & { ownerId?: string | null }, expired?: boolean }) {
  const applyUrl = realApplyUrl(job, expired)
  const shared = isForwardedLead(job) || isSocialPostHref(job.sourceUrl)
  if (!job.sourceUrl && !applyUrl) return null
  return <div className="actions">
    {applyUrl && <a className="button primary" href={applyUrl} target="_blank" rel="noreferrer"><ExternalLink/>Apply on portal</a>}
    {job.sourceUrl && <a className="button" href={job.sourceUrl} target="_blank" rel="noreferrer"><ExternalLink/>{shared ? 'Shared post' : job.attribution ? 'Source · ' + job.attribution : 'View source'}</a>}
  </div>
}

const exampleQueries = [
  'Remote React & TypeScript roles in India',
  'Fresher software developer in Bengaluru',
  'Junior Python backend engineer in India',
]

export function PublicJobs({ personal }: { personal: boolean }) {
  const [rows, setRows] = useState<Listing[]>([])
  const [more, setMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<(Listing | SearchListing) | null>(null)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [searchResult, setSearchResult] = useState<SearchResponse | null>(null)
  const [savingId, setSavingId] = useState('')
  const [savedIds, setSavedIds] = useState<Record<string, number>>({})
  const [filters, setFilters] = useState<JobFilterState>(emptyJobFilters)
  const [candidateSkills, setCandidateSkills] = useState<string[]>([])

  async function load(after?: string) {
    setLoading(true); setError('')
    try {
      const page = await request<Listing[]>('discovery' + (after ? '?after=' + encodeURIComponent(after) : ''))
      setRows(old => after ? [...old, ...page] : page); setMore(page.length === 100)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load roles.') } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (!personal) { setCandidateSkills([]); return }
    let active = true
    void request<{ parsedJson?: { skills?: string[] } } | null>('workspace/profile')
      .then(p => { if (active && Array.isArray(p?.parsedJson?.skills)) setCandidateSkills(p.parsedJson.skills) })
      .catch(() => { /* Unauthenticated or profile not yet created */ })
    return () => { active = false }
  }, [personal])

  async function addPublicSkill(skill: string) {
    try {
      const res = await request<{ profile: { parsedJson?: { skills?: string[] } } }>('workspace/profile/skills', 'POST', { skill })
      if (Array.isArray(res.profile?.parsedJson?.skills)) {
        setCandidateSkills(res.profile.parsedJson.skills)
      }
      showToast(`Added "${skill}" to your profile.`, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unable to save skill to profile.', 'error')
      throw e
    }
  }

  async function runSearch(text: string, forceWeb = false) {
    const trimmed = text.trim()
    if (trimmed.length < 2) {
      setSearchError('Enter at least 2 characters to search.')
      return
    }
    setQuery(trimmed)
    setSearching(true); setSearchError('')
    try {
      const data = await request<SearchResponse>('discovery/search', 'POST', { query: trimmed, forceWeb })
      setSearchResult(data)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Search failed. Try again.'
      setSearchError(msg)
      showToast(msg, 'error')
    } finally {
      setSearching(false)
    }
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void runSearch(query)
  }

  function clearSearch() {
    setQuery('')
    setSearchResult(null)
    setSearchError('')
  }

  const [application, setApplication] = useState<Lead | null>(null)

  function emailButton(item: Listing) {
    if (!personal || !item.recruiterEmail) return null
    return <button type="button" className="btn-compact" disabled={!!savingId}
      onClick={() => void saveToQueue(item, true)}><Mail size={14}/>Save &amp; email with resume</button>
  }

  async function saveToQueue(item: Listing | SearchListing, email = false) {
    setSavingId(item.id)
    const isWebCrawl = 'origin' in item && item.origin === 'web_crawl'
    try {
      const payload = isWebCrawl
        ? {
            listing: {
              deadline: item.deadline,
              company: item.company,
              role: item.role,
              location: item.location || 'Unspecified',
              sourceType: (['GREENHOUSE', 'LEVER', 'ASHBY', 'HIMALAYAS', 'REMOTIVE', 'MANUAL'].includes(item.sourceType)
                ? item.sourceType
                : 'MANUAL') as 'GREENHOUSE' | 'LEVER' | 'ASHBY' | 'HIMALAYAS' | 'REMOTIVE' | 'MANUAL',
              workMode: (item.workMode as 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNKNOWN') || 'UNKNOWN',
              experienceLevel: (item.experienceLevel as 'INTERN' | 'FRESHER' | 'JUNIOR' | 'MID' | 'SENIOR' | 'STAFF' | 'UNKNOWN') || 'UNKNOWN',
              skills: item.skills || [],
              summary: item.summary ?? null,
              compensation: item.compensation ?? null,
              experienceText: item.experienceText ?? null,
              minYearsExp: item.minYearsExp ?? null,
              maxYearsExp: item.maxYearsExp ?? null,
              applyUrl: item.applyUrl,
              sourceUrl: item.sourceUrl ?? null,
              attribution: item.attribution ?? 'Web search',
            },
          }
        : { jobLeadId: item.id }
      const saved = await request<{ id: string; matchScore: number; lead: Lead }>('workspace/leads/save', 'POST', payload)
      setSavedIds(prev => ({ ...prev, [item.id]: saved.matchScore }))
      if (email) {
        if (saved.lead.status === 'APPLIED' || saved.lead.emailDispatch) {
          showToast('Already applied or awaiting delivery confirmation.', 'info')
          return
        }
        setDetail(null)
        setApplication(saved.lead)
        return
      }
      showToast(`Saved "${item.role}" at ${item.company} in Social leads.`, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unable to save this role.', 'error')
    } finally {
      setSavingId('')
    }
  }

  const results = searchResult ? searchResult.results : rows
  const now = useDeadlineClock(results.map(j => j.deadline))
  const displayed: Array<Listing | SearchListing> = results.filter(j => !j.deadline || Date.parse(j.deadline) > now)
  const filtered = displayed.filter(j => matchesJobFilters(j, filters))
  const hasFilters = countActiveFilters(filters) > 0

  return <main className="workspace stitch-main">
    <div className="stitch-page-head">
      <div>
        <div className="eyebrow">India-first boards &amp; web crawl</div>
        <h1>Open roles</h1>
        <p className="stitch-page-sub">Prioritizes latest India openings from Naukri, Indeed, Unstop, Internshala &amp; portals; checks open jobs first, then crawls live.</p>
      </div>
    </div>

    <section className="stitch-subcard nl-search-panel" aria-label="Natural language job search">
      <form className="nl-search-form" onSubmit={submitSearch}>
        <label className="nl-search-input-wrap">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="e.g. Remote React & TypeScript frontend engineer in India…"
            maxLength={300}
            aria-label="Natural language job search"
          />
        </label>
        <div className="nl-search-buttons">
          <button type="submit" className="primary" disabled={searching}>{searching ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}{searching ? 'Searching…' : 'Search jobs'}</button>
          {searchResult && <button type="button" disabled={searching} onClick={clearSearch}>Clear</button>}
        </div>
      </form>
      <div className="nl-examples">
        <span className="muted">Try:</span>
        {exampleQueries.map(sample => <button key={sample} type="button" className="nl-chip" disabled={searching} onClick={() => void runSearch(sample)}>{sample}</button>)}
      </div>
      {searching && <div className="loader-banner" role="status"><Loader2 size={16} className="spin" /><span>Searching open roles &amp; crawling job boards…</span></div>}
      {searchError && <p role="alert" className="nl-status">{searchError}</p>}
      {searchResult && <div className="nl-status-box">
        <div className="spread">
          <div className="nl-status-text">
            {searchResult.source === 'open_jobs' && <>
              <strong>Matched {searchResult.results.length} open {searchResult.results.length === 1 ? 'role' : 'roles'}</strong>
              <span>Checked {searchResult.openCheckedCount} saved open listings</span>
            </>}
            {searchResult.source === 'web_crawl' && <>
              <strong><Globe size={15} /> Found {searchResult.results.length} {searchResult.results.length === 1 ? 'role' : 'roles'} via web crawl</strong>
              <span>No match in {searchResult.openCheckedCount} saved open jobs · Crawled: {searchResult.crawledSources.join(', ')}</span>
            </>}
            {searchResult.source === 'none' && <>
              <strong>No matching roles found</strong>
              <span>Checked {searchResult.openCheckedCount} open jobs and crawled {searchResult.crawledSources.join(', ') || 'live job sources'}</span>
            </>}
          </div>
          {searchResult.source === 'open_jobs' && <button type="button" className="btn-compact" disabled={searching} onClick={() => void runSearch(searchResult.query, true)}>{searching ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}Crawl web too</button>}
        </div>
        {(searchResult.intent.skills.length > 0 || searchResult.intent.workModes.length > 0 || searchResult.intent.experienceLevels.length > 0 || searchResult.intent.locations.length > 0 || searchResult.intent.keywords.length > 0) && <div className="chips compact-chips">
          {searchResult.intent.skills.map(s => <span key={'sk-' + s}>Skill: {s}</span>)}
          {searchResult.intent.workModes.map(m => <span key={'wm-' + m}>{readable(m)}</span>)}
          {searchResult.intent.experienceLevels.map(l => <span key={'lv-' + l}>{readable(l)}</span>)}
          {searchResult.intent.locations.map(loc => <span key={'lc-' + loc}>Location: {loc}</span>)}
          {searchResult.intent.keywords.map(k => <span key={'kw-' + k}>{k}</span>)}
        </div>}
      </div>}
    </section>

    {searchResult && displayed.length === 0 && !searching && <div className="panel empty">
      <Search />
      <h2>No jobs matched “{searchResult.query}”</h2>
      <p>Try broadening the location, removing strict constraints, or switching keywords.</p>
      <button type="button" onClick={clearSearch}>Show all open roles</button>
    </div>}

    {displayed.length > 0 && (
      <JobFiltersBar items={displayed} filters={filters} onChange={setFilters} totalFiltered={filtered.length} />
    )}

    {displayed.length > 0 && filtered.length === 0 && hasFilters && (
      <div className="panel empty">
        <Inbox />
        <h2>No matching roles for these filters</h2>
        <p>Reset one or more filters (role, experience, skills, or CTC) to view all {displayed.length} roles.</p>
        <button type="button" onClick={() => setFilters(emptyJobFilters)}>Clear filters</button>
      </div>
    )}

    <div className="stitch-leads-grid">
      {filtered.map((j, idx) => {
        const searchItem = 'relevanceScore' in j ? j : null
        const savedScore = savedIds[j.id]
        const metaParts = [
          j.attribution || readable(j.sourceType),
          j.workMode && j.workMode !== 'UNKNOWN' ? readable(j.workMode) : '',
          j.experienceText || '',
          j.compensation || '',
        ].filter(Boolean)
        return <motion.article
          key={j.id}
          className="stitch-lead-card"
          initial={idx < 12 ? { opacity: 0, y: 12 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: idx < 12 ? idx * 0.025 : 0, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="stitch-lead-head">
            <CompanyMonogram company={j.company} />
            <div className="stitch-lead-title">
              <h3>{j.role}</h3>
              <p className="lead-company">{j.company}{j.location ? ' · ' + j.location : ''}</p>
            </div>
            {searchItem && <span className="stitch-match-pill" title="Based on your search terms">{searchItem.relevanceScore}% search relevance</span>}
          </div>
          <AddedAt value={j.createdAt} />
          <ApplyBy deadline={j.deadline} />
          <p className="lead-meta-line">{metaParts.join(' · ')}</p>
          {!!j.skills?.length && <ul className="skill-list compact-skills">
            {j.skills.slice(0, 4).map((s, n) => <li key={n}>{s}</li>)}
            {j.skills.length > 4 && <li className="skill-more">+{j.skills.length - 4}</li>}
          </ul>}
          {searchItem && searchItem.matchHighlights.length > 0 && <p className="nl-highlights">{searchItem.matchHighlights.join(' · ')}</p>}
          <p className="lead-summary">{j.summary || 'Open details or apply directly on the company portal.'}</p>
          <div className="stitch-card-footer">
            <div className="stitch-card-footer-left">
              <button type="button" className="btn-compact" onClick={() => setDetail(j)}>Details</button>
              {emailButton(j)}
              {personal && (savedScore !== undefined
                ? <span className="stitch-match-pill">{savedScore ? 'Saved · ' + savedScore + '%' : 'Saved'}</span>
                : <button type="button" className="btn-compact" disabled={savingId === j.id} onClick={() => void saveToQueue(j)}>{savingId === j.id ? <Loader2 size={14} className="spin" /> : <BookmarkPlus size={14} />}{savingId === j.id ? 'Saving…' : 'Save'}</button>)}
            </div>
            {j.applyUrl && <a className="button primary btn-compact" href={j.applyUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />Apply</a>}
          </div>
        </motion.article>
      })}
    </div>

    {!searchResult && <>
      {error && <p role="alert">{error}</p>}
      <div className="load-more">
        {loading ? <div className="loader-inline" role="status"><Loader2 size={18} className="spin" /><span>Loading open roles…</span></div> : more || error ? <button type="button" onClick={() => load(rows.at(-1)?.id)}>{error ? 'Retry' : 'Load more roles'}</button> : !displayed.length && <p>No open roles yet. <a href="#queue" className="textlink">Explore the sample queue</a></p>}
      </div>
    </>}

    {application && <SiteApply lead={application} close={() => setApplication(null)}
      saveDraft={(coldEmailSubject, coldEmailBody) => setApplication({ ...application, coldEmailSubject, coldEmailBody })}
      done={() => { setApplication(null); showToast('Application recorded in Applied jobs.', 'success') }}/>}
    {detail && (!detail.deadline || Date.parse(detail.deadline) > now) && <Dialog title={detail.role} subtitle={detail.company + (detail.location ? ' · ' + detail.location : '')} close={() => setDetail(null)}>
      <div className="lead-detail-modal">
        <div className="stitch-modal-badges">
          <span className="stitch-cat-pill">{readable(detail.sourceType)}</span>
          <span className="stitch-verified-pill">{'origin' in detail && detail.origin === 'web_crawl' ? 'Web crawl' : 'Verified open'}</span>
        </div>
        <AddedAt value={detail.createdAt} />
        <ApplyBy deadline={detail.deadline} />
        {personal && !('origin' in detail && detail.origin === 'web_crawl') && <CareerCopilot key={detail.id} job={detail}/>}
        <JobFacts {...detail} candidateSkills={candidateSkills} onAddSkill={personal ? addPublicSkill : undefined} />
        <ReferralFinderPanel company={detail.company} role={detail.role} location={detail.location} personal={Boolean(personal)} autoLoad />
        <div className="stitch-modal-footer-split">
          <div><Links job={detail} />{emailButton(detail)}</div>
          {personal && (savedIds[detail.id] !== undefined
            ? <span className="stitch-match-pill">{savedIds[detail.id] ? 'Saved · ' + savedIds[detail.id] + '%' : 'Saved'}</span>
            : <button type="button" className="primary" disabled={savingId === detail.id} onClick={() => void saveToQueue(detail)}>{savingId === detail.id ? <Loader2 size={15} className="spin" /> : <BookmarkPlus size={15} />}{savingId === detail.id ? 'Saving…' : 'Save to queue'}</button>)}
        </div>
      </div>
    </Dialog>}
  </main>
}

function SourceDescription({ id }: { id: string }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  async function load() {
    setLoading(true)
    try {
      const source = await request<{ text: string }>('workspace/leads/' + id + '/source')
      setText(source.text || 'No additional source description was captured.')
    } catch (e) { showToast(e instanceof Error ? e.message : 'Could not load description.', 'error') }
    finally { setLoading(false) }
  }
  return text ? <details open><summary>Full captured description</summary><p style={{ whiteSpace: 'pre-wrap' }}>{text}</p></details>
    : <button disabled={loading} onClick={load}>{loading ? 'Loading…' : 'Read full captured description'}</button>
}

function DuplicateNotice({ lead }: { lead: Lead }) {
  return lead.duplicate ? <small className="lead-state warn">
    {lead.duplicate.applied ? 'Possible duplicate of an application' : 'Possible duplicate'} / {lead.duplicate.sources.map(readable).join(', ')}
  </small> : null
}

function EmailApplication({ lead, open }: { lead: Lead, open: () => void }) {
  if (!lead.jobLead.recruiterEmail || lead.status === 'APPLIED' || lead.emailDispatch) return null
  return <button type="button" className="btn-compact" onClick={open}>
    <Mail size={14}/>Email with resume
  </button>
}

function OutreachBox({ lead, copy, replace, open }: {
  lead: Lead
  copy: (text: string) => Promise<void>
  replace?: (lead: Lead) => void
  open?: () => void
}) {
  const [writing, setWriting] = useState(false)
  async function rewrite() {
    setWriting(true)
    try {
      const draft = await request<Pick<Lead, 'coldEmailSubject' | 'coldEmailBody' | 'referralDmBody'>>(
        'workspace/leads/' + lead.jobLead.id + '/draft-ai', 'POST', { kind })
      replace?.(kind === 'email'
        ? { ...lead, coldEmailSubject: draft.coldEmailSubject, coldEmailBody: draft.coldEmailBody }
        : { ...lead, referralDmBody: draft.referralDmBody })
    } catch (error) {
      showToast((error as Error).message, 'error')
    } finally {
      setWriting(false)
    }
  }
  const [kind, setKind] = useState<'email' | 'referral'>('email')
  const j = lead.jobLead
  const gmail = new URLSearchParams({
    view: 'cm',
    to: j.recruiterEmail || '',
    su: lead.coldEmailSubject || '',
    body: lead.coldEmailBody || '',
  })
  return <section className="outreach-box" aria-label="Outreach drafts">
    <div className="spread"><h3>Outreach drafts</h3><span className="muted">{j.recruiterEmail ? 'To: ' + j.recruiterEmail : 'Ready to personalize'}</span></div>
    <div className="segments">
      <button type="button" disabled={writing} aria-pressed={kind === 'email'} onClick={() => setKind('email')}>Cold email</button>
      <button type="button" disabled={writing} aria-pressed={kind === 'referral'} onClick={() => setKind('referral')}>Referral DM</button>
    </div>
    <div className="draft">
      {kind === 'email' ? <><strong>{lead.coldEmailSubject}</strong><p>{lead.coldEmailBody || 'Generate an email with AI.'}</p></> : <p>{lead.referralDmBody || 'Generate a referral DM with AI.'}</p>}
    </div>
    <div className="actions compact">
      {replace && lead.status !== 'APPLIED' && !lead.emailDispatch &&
        <button type="button" disabled={writing} onClick={rewrite}><Sparkles/>{writing ? 'Writing...' : (kind === 'email' ? lead.coldEmailBody : lead.referralDmBody) ? 'Rephrase with AI' : 'Write with AI'}</button>}
      {kind === 'email' && !writing && open && <EmailApplication lead={lead} open={open}/>}
      {kind === 'email' && lead.coldEmailBody && <>
        <a className="button" target="_blank" rel="noreferrer" href={'https://mail.google.com/mail/?' + gmail}><Mail/>Open in Gmail</a>
        <button type="button" onClick={() => copy((lead.coldEmailSubject ? lead.coldEmailSubject + '\n\n' : '') + lead.coldEmailBody!)}><Clipboard/>Copy email</button>
      </>}
      {lead.referralDmBody && <button type="button" onClick={() => copy(lead.referralDmBody!)}><Clipboard/>Copy referral DM</button>}
    </div>
  </section>
}

function LeadDetailView({
  lead,
  isExpired,
  hasKey,
  candidateSkills,
  busy,
  onChangeStatus,
  onReextract,
  onRemove,
  onAddSkill,
  onCopy,
  replace,
  open,
}: {
  replace?: (lead: Lead) => void
  open: () => void
  lead: Lead
  isExpired: boolean
  hasKey?: boolean
  candidateSkills?: string[]
  busy: string
  onChangeStatus: (id: string, status: string) => Promise<void>
  onReextract?: (id: string) => Promise<void>
  onRemove?: (id: string) => Promise<void>
  onAddSkill?: (skill: string) => Promise<void>
  onCopy: (text: string) => Promise<void>
}) {
  const [proof,setProof]=useState('')
  const j = lead.jobLead
  return <>
    <div className="spread">
      <span className="eyebrow">{readable(j.sourceType)}</span>
      <div className="lead-badges">
        <span className="badge">{readable(lead.status)}</span>
        <span className={'badge' + (isExpired ? ' badge-warn' : '')}>{isExpired ? 'Closed' : j.linkStatus === 'OPEN' ? 'Verified open' : 'Unverified'}</span>
      </div>
    </div>
    <div className="role-head">
      <CompanyMonogram company={j.company}/>
      <div><h2>{j.role}</h2><span>{j.company}{j.location ? ' · ' + j.location : ''}</span></div>
    </div>
    <div className="chips">
      {j.location && <span><MapPin/>{j.location}</span>}
      {j.workMode !== 'UNKNOWN' && <span>{readable(j.workMode)}</span>}
      {(j.experienceText || j.experienceLevel !== 'UNKNOWN') && <span>{j.experienceText || readable(j.experienceLevel)}</span>}
      {j.compensation && <span>{j.compensation}</span>}
      <DuplicateNotice lead={lead}/>
      <AddedAt value={j.createdAt} />
      <ApplyBy deadline={j.deadline} />
    </div>
    <Links job={j} expired={isExpired}/>
    <CareerCopilot key={j.id + lead.status} job={j}/>
    <JobFacts {...j} candidateSkills={candidateSkills} matchReason={lead.matchReason} onAddSkill={onAddSkill}/>
    {j.sharedContent && (isForwardedLead(j) || j.sharedContent !== j.summary) && (
      <section className="shared-content-box" aria-label="Shared content">
        <h3>Shared content</h3>
        <p>{j.sharedContent}</p>
      </section>
    )}
    <SourceDescription id={j.id}/>
    <MatchDetails score={lead.matchScore} reason={lead.matchReason} decision={lead.decision}/>
    {j.eligibility && j.eligibility !== j.location && <p className="meta"><strong>Eligibility:</strong> {j.eligibility}</p>}
    <OutreachBox lead={lead} copy={onCopy} replace={replace} open={isExpired ? undefined : open}/>
    <InterviewPrep lead={lead}/>
    <ReferralFinderPanel jobId={j.id} company={j.company} role={j.role} location={j.location} personal autoLoad onCopy={onCopy}/>
    {lead.receipt && <section><h3>Submission receipt</h3><p>{lead.receipt.provider} · {lead.receipt.recipient} · {lead.appliedAt?.slice(0,10)}</p>
      {lead.receipt.reference && <p>Message ID · {lead.receipt.reference}</p>}
      {lead.receipt.provider==='Lever' && <button onClick={async()=>{try{setProof((await request<{image:string}>('workspace/leads/'+j.id+'/proof')).image)}catch(e){showToast((e as Error).message,'info')}}}>View confirmation screenshot</button>}
      {proof && <img style={{maxWidth:'100%'}} src={proof} alt="Employer submission confirmation"/>}
    </section>}
    {!isExpired && <ReferralEmail lead={lead}/>}
    {!isExpired && <div className="detail-footer">
      <div className="actions">
        {lead.status === 'QUEUED' ? <>
          <button type="button" disabled={!!busy} onClick={() => onChangeStatus(j.id, 'SKIPPED')}>Skip</button>
          <button type="button" disabled={!!busy} onClick={() => onChangeStatus(j.id, 'SNOOZED')}><Clock3/>Snooze 24h</button>
        </> : <button type="button" disabled={!!busy} onClick={() => onChangeStatus(j.id, 'QUEUED')}>Return to queue</button>}
        {onReextract && j.ownerId && <button type="button" disabled={!!busy} onClick={() => onReextract(j.id)}>{busy === j.id ? <Loader2 className="spin"/> : <RefreshCw/>}{busy === j.id ? 'Extracting…' : 'Check job page'}</button>}
        {onRemove && <button type="button" className="btn-danger" disabled={!!busy} onClick={() => onRemove(j.id)}>{busy === j.id ? <Loader2 className="spin"/> : <Trash2/>}Remove</button>}
      </div>
      <div className="actions">
        <CvBuilder key={j.id} jobId={j.id} role={j.role} company={j.company} hasKey={hasKey}/>
        {['QUEUED', 'PICKED'].includes(lead.status) && <button type="button" className="primary" disabled={!!busy} onClick={() => onChangeStatus(j.id, 'APPLIED')}>{busy === j.id ? <Loader2 className="spin"/> : <Check/>}Mark applied</button>}
      </div>
    </div>}
  </>
}

function CaptionPasteForm({
  busy,
  text,
  setText,
  onSubmit,
  onDismiss,
}: {
  busy: boolean
  text: string
  setText: (v: string) => void
  onSubmit: () => void
  onDismiss?: () => void
}) {
  return <form className="modal-form" onSubmit={e => { e.preventDefault(); if (text.trim()) onSubmit() }}>
    <label>Paste caption for this blocked post
      <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder="Paste the reel caption or job details here and click Re-extract with caption…"/>
    </label>
    <div className="actions">
      <button type="submit" className="primary btn-compact" disabled={busy || !text.trim()}>Re-extract with caption</button>
      {onDismiss && <button type="button" className="btn-compact" onClick={onDismiss}>Dismiss</button>}
    </div>
  </form>
}

export function LiveLeads({
  leads,
  queue,
  missed = false,
  picked = false,
  home = false,
  social = false,
  review = false,
  applied = false,
  hasKey,
  candidateSkills,
  update,
  replace,
  remove,
  onAddSkill,
}: {
  leads: Lead[]
  queue: boolean
  missed?: boolean
  picked?: boolean
  home?: boolean
  social?: boolean
  review?: boolean
  applied?: boolean
  hasKey?: boolean
  candidateSkills?: string[]
  update: (id: string, status: string) => void
  replace?: (lead: Lead) => void
  remove?: (id: string) => void
  onAddSkill?: (skill: string, leadId: string) => Promise<void>
}) {
  const [busy, setBusy] = useState('')
  const [detailId, setDetailId] = useState('')
  const [applying, setApplying] = useState<Lead | null>(null)
  const [pasteId, setPasteId] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [filters, setFilters] = useState<JobFilterState>(emptyJobFilters)
  const now = useDeadlineClock(leads.map(l => l.jobLead.deadline))
  const expired = (l: Lead) => l.jobLead.linkStatus === 'EXPIRED' || Boolean(l.jobLead.deadline && Date.parse(l.jobLead.deadline) <= now)
  const [feed, setFeed] = useState('Fresh')
  const [stage, setStage] = useState('')
  const tracking = applied || (home && (feed === 'Tracker' || feed === 'Follow-ups'))
  const dashboardLeads = home ? leads.filter(l => l.status === 'APPLIED' || !expired(l)) : []
  const selected = home ? dashboardLeads.filter(l => inFeed(l, feed, now))
    .sort((a,b) => Date.parse((tracking ? b.appliedAt : b.jobLead.createdAt) || '') - Date.parse((tracking ? a.appliedAt : a.jobLead.createdAt) || ''))
    : review ? leads.filter(l => l.status === 'QUEUED' && l.decision === 'review')
    : picked ? leads.filter(l => l.status === 'PICKED') : queue
    ? leads.filter(l => l.status === 'QUEUED' && !expired(l))
    : applied
      ? leads.filter(l => l.status === 'APPLIED')
      : leads
  const baseRows = tracking ? selected : selected.filter(l => expired(l) === missed)
  const rows = baseRows.filter(l => (!tracking || !stage || stageOf(l) === stage) && matchesJobFilters({ ...l.jobLead, status: l.status }, filters))
  const detailLead = detailId ? rows.find(l => l.jobLead.id === detailId) || baseRows.find(l => l.jobLead.id === detailId) || null : null
  const hasFilters = countActiveFilters(filters) > 0

  async function change(id: string, status: string, exit?: Promise<void>) {
    setBusy(id)
    try {
      await request('workspace/leads/' + id, 'PATCH', { status })
      await exit
      update(id, status)
      if (status === 'PICKED') {
        const lead = leads.find(l => l.jobLead.id === id)
        if (lead) setApplying({ ...lead, status })
      } else showToast('Lead status updated.', 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Update failed.', 'error')
      if (exit) throw e
    } finally {
      setBusy('')
    }
  }
  async function reextract(id: string, text?: string) {
    setBusy(id)
    try {
      const updated = await request<Lead>('workspace/leads/' + id + '/reextract', 'POST', text ? { text } : {})
      replace?.(updated)
      setPasteId(''); setPasteText('')
      showToast(expired(updated) ? 'Applications closed. Find this job in Missed.' : updated.jobLead.applyUrl ? 'Job details refreshed.' : 'Lead saved. No matching job link found.', 'info')
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unable to re-extract lead.'
      showToast(msg, 'error')
      if (/paste its caption/i.test(msg) && detailId === id) {
        setPasteId(id)
      }
    } finally {
      setBusy('')
    }
  }
  async function deleteLead(id: string) {
    setBusy(id)
    try {
      await request('workspace/leads/' + id, 'DELETE')
      if (detailId === id) setDetailId('')
      remove?.(id)
      showToast('Lead removed.', 'info')
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unable to remove lead.', 'error')
    } finally {
      setBusy('')
    }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); showToast('Draft copied.', 'success') }
    catch { showToast('Select the draft and copy it manually.', 'info') }
  }

  const emptyMessage = missed ? 'Unapplied jobs appear here when they close.' : review ? 'There are no jobs waiting for more information.'
    : social
    ? 'No social or Telegram leads yet. Forward a post to your linked Telegram bot or click Add lead above.'
    : applied
      ? 'Mark any role as Applied from your Queue or Leads tab to track your submitted applications here.'
      : queue
        ? 'No queued matches right now. Upload or refine your resume, or add a hiring post.'
        : 'No matching leads found yet. Upload your resume in Profile & Resume or refresh matches.'

  return <>
    {home && <Dashboard leads={dashboardLeads} feed={feed} now={now} select={next => {
      setFeed(next); setStage(''); setFilters(emptyJobFilters)
    }}/>}
    {tracking && <div className="home-switch" aria-label="Application stages">
      {['', ...stages].map(s => <button key={s} className="btn-compact" aria-pressed={stage === s} onClick={() => setStage(s)}>
        {s ? stageLabel(s) : 'All'} ({baseRows.filter(l => !s || stageOf(l) === s).length})
      </button>)}
    </div>}
    {picked && <BatchApplications leads={rows} sent={id=>update(id,'APPLIED')}/>}
    {baseRows.length > 0 && (
      <JobFiltersBar
        items={baseRows.map(l => ({ ...l.jobLead, status: l.status }))}
        filters={filters}
        onChange={setFilters}
        showStatus={!queue && !applied && !review && !missed}
        totalFiltered={rows.length}
      />
    )}
    {!rows.length && !(home && ['Hidden','Watchlist'].includes(feed)) && <div className="panel empty">
      <Inbox />
      <h2>{hasFilters ? 'No matching leads for these filters' : home || tracking ? 'No jobs in this view' : missed ? 'No missed jobs' : review ? 'Nothing to review' : picked ? 'No picked jobs yet' : social ? 'No social leads yet' : applied ? 'No applied jobs yet' : queue ? 'Your queue is clear' : 'No matching leads yet'}</h2>
      <p>{hasFilters ? 'Reset filters to see all matching leads.' : home || tracking ? 'Explore fresh jobs or select another view.' : picked ? 'Pick a job from your morning queue to see it here.' : emptyMessage}</p>
      {hasFilters ? <button type="button" onClick={() => setFilters(emptyJobFilters)}>Clear filters</button> : applied && <a href="#account/queue" className="button">Review Morning queue</a>}
    </div>}
    {rows.length > 0 && queue && (
      <div className="stitch-queue-shell">
        <div className="stitch-queue-head">
          <h1>Morning queue</h1>
          <span className="stitch-count-pill">{rows.length} {rows.length === 1 ? 'role' : 'roles'} to review</span>
        </div>
        <div className="stitch-deck-stage">
          {rows.length > 2 && <div className="stitch-stack-layer layer-2" aria-hidden="true" />}
          {rows.length > 1 && <div className="stitch-stack-layer layer-1" aria-hidden="true" />}
          <div className="swipe-deck">
            {rows.slice(0, 2).map((l, index) => {
              const j = l.jobLead
              const matchedSet = matchedSkillSet(candidateSkills, l.matchReason)
              const hasProfile = matchedSet.size > 0
              const ordered = hasProfile
                ? [...j.skills].sort((a, b) => Number(matchedSet.has(normalizeSkillKey(b))) - Number(matchedSet.has(normalizeSkillKey(a))))
                : j.skills
              const metaLine = [
                readable(j.sourceType),
                j.workMode !== 'UNKNOWN' ? readable(j.workMode) : '',
                j.experienceText || (j.experienceLevel !== 'UNKNOWN' ? readable(j.experienceLevel) : ''),
                j.compensation || '',
              ].filter(Boolean).join(' · ')
              const forwarded = isForwardedLead(j)
              return <SwipeCard
                key={j.id}
                active
                behind={index > 0}
                busy={!!busy}
                remaining={rows.length}
                onDetails={() => setDetailId(j.id)}
                onDecision={(pick, exit) => change(j.id, pick ? 'PICKED' : 'SKIPPED', exit)}
              >
                <div className="stitch-lead-head">
                  <CompanyMonogram company={j.company} />
                  <div className="stitch-lead-title">
                    <h3>{j.role}</h3>
                    <p className="lead-company">{j.company}{j.location ? ' · ' + j.location : ''}</p>
                  </div>
                  <div className="stitch-score-col">
                    <span className="stitch-match-pill">{l.stretch ? 'Stretch · ' : ''}{l.matchScore}% Match</span>
                    {forwarded && <span className="stitch-tag-muted">Social lead</span>}
                  </div>
                </div>
                <DuplicateNotice lead={l}/>
                <AddedAt value={j.createdAt} />
                <ApplyBy deadline={j.deadline} />
                {metaLine && <p className="lead-meta-line">{metaLine}</p>}
                {!!ordered.length && <ul className="skill-list compact-skills">
                  {ordered.slice(0, 4).map((s, n) => {
                    const matched = hasProfile && matchedSet.has(normalizeSkillKey(s))
                    return <li key={n} className={hasProfile ? (matched ? 'skill-matched' : 'skill-unmatched') : undefined}>
                      {matched && <Check size={12} aria-hidden="true" />}{s}
                    </li>
                  })}
                  {ordered.length > 4 && <li className="skill-more">+{ordered.length - 4}</li>}
                </ul>}
                <EmailApplication lead={l} open={() => setApplying(l)}/>
                <div className="stitch-queue-snapshot">
                  <p className="lead-summary">{j.summary || 'Open details to view match breakdown, outreach drafts, and referral contacts.'}</p>
                </div>
              </SwipeCard>
            })}
          </div>
        </div>
      </div>
    )}
    {rows.length > 0 && !queue && (
      <div className="stitch-leads-grid">
        {rows.map((l) => {
          const j = l.jobLead
          const isExpired = expired(l)
          const matchedSet = matchedSkillSet(candidateSkills, l.matchReason)
          const hasProfile = matchedSet.size > 0
          const ordered = hasProfile
            ? [...j.skills].sort((a, b) => Number(matchedSet.has(normalizeSkillKey(b))) - Number(matchedSet.has(normalizeSkillKey(a))))
            : j.skills
          const metaLine = [
            readable(j.sourceType),
            j.workMode !== 'UNKNOWN' ? readable(j.workMode) : '',
            j.experienceText || (j.experienceLevel !== 'UNKNOWN' ? readable(j.experienceLevel) : ''),
            j.compensation || '',
          ].filter(Boolean).join(' · ')
          const unindexed = needsReindex(j)
          const cardApplyUrl = realApplyUrl(j, isExpired)
          const forwarded = isForwardedLead(j)
          const hasSharedPostLink = Boolean(j.sourceUrl) && (forwarded || isSocialPostHref(j.sourceUrl))
          return <SwipeCard key={j.id} active={false} busy={!!busy} onDecision={(pick, exit) => change(j.id, pick ? 'PICKED' : 'SKIPPED', exit)}>
            <div className="stitch-lead-head">
              <CompanyMonogram company={j.company} />
              <div className="stitch-lead-title">
                <h3>{j.role}</h3>
                <p className="lead-company">{j.company}{j.location ? ' · ' + j.location : ''}</p>
              </div>
              <div className="stitch-score-col">
                {l.decision === 'review' || l.decision === 'excluded'
                  ? <span className="badge badge-warn">{l.decision === 'review' ? 'Needs review' : 'Outside preferences'}</span>
                  : <span className="stitch-match-pill">{l.stretch ? 'Stretch · ' : ''}{l.matchScore}% Match</span>}
                <span className={'lead-state' + (isExpired || unindexed ? ' warn' : '')}>
                  {l.status === 'APPLIED' && l.appliedAt
                    ? `Applied · ${l.appliedAt.slice(0, 10)}`
                    : isExpired
                      ? 'Expired'
                      : unindexed
                        ? 'Unindexed'
                        : forwarded
                          ? 'Social lead'
                          : l.status === 'QUEUED' && (l.decision === 'review' || l.decision === 'excluded') ? null : readable(l.status)}
                </span>
              </div>
            </div>
            {(l.decision === 'review' || l.decision === 'excluded') && <p className="lead-state warn">{l.matchReason}</p>}
            <DuplicateNotice lead={l}/>
            {l.status === 'APPLIED' && l.appliedAt && <small>Submitted {addedFormat.format(new Date(l.appliedAt))} IST</small>}
            <AddedAt value={j.createdAt} />
            <ApplyBy deadline={j.deadline} />
            {metaLine && <p className="lead-meta-line">{metaLine}</p>}
            {!!ordered.length && <ul className="skill-list compact-skills">
              {ordered.slice(0, 4).map((s, n) => {
                const matched = hasProfile && matchedSet.has(normalizeSkillKey(s))
                return <li key={n} className={hasProfile ? (matched ? 'skill-matched' : 'skill-unmatched') : undefined}>
                  {matched && <Check size={12} aria-hidden="true" />}{s}
                </li>
              })}
              {ordered.length > 4 && <li className="skill-more">+{ordered.length - 4}</li>}
            </ul>}
            <p className="lead-summary">{j.summary || 'Open details to view match breakdown, outreach drafts, and job notes.'}</p>
            <div className="stitch-card-footer">
              <div className="stitch-card-footer-left">
                <button type="button" className="btn-compact" onClick={() => setDetailId(j.id)}>Details</button>
                {remove && l.status !== 'APPLIED' && !review && !missed && <button type="button" className="quick-delete" disabled={!!busy}
                  title="Delete lead" aria-label={`Delete ${j.role} at ${j.company}`} onClick={() => deleteLead(j.id)}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>}
                {due(l, now) && <FollowUpEditor lead={l} recorded={() => replace?.({ ...l, outcome: 'Followed up' })}/>}
                {!missed && <EmailApplication lead={l} open={() => setApplying(l)}/>}
                {missed ? null : (l.status === 'PICKED' || (l.status === 'QUEUED' && /^https:\/\/(?:jobs(?:\.eu)?\.lever\.co|(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io)\//i.test(j.applyUrl))) && (!j.recruiterEmail || l.emailDispatch) ? (
                  <button type="button" className="btn-compact" disabled={!!l.emailDispatch} onClick={() => setApplying(l)}>
                    {l.emailDispatch === 'sent' ? 'Mail sent' : l.emailDispatch ? 'Awaiting confirmation' : 'Review & Apply'}
                  </button>
                ) : l.status === 'APPLIED' ? (
                  <label className="outcome-select">
                    <span className="sr-only">Outcome</span>
                    <select value={l.outcome || ''} onChange={async e => {
                      const outcome = e.target.value || null
                      try { await request('workspace/leads/' + j.id + '/outcome', 'PATCH', { outcome }); replace?.({ ...l, outcome }) }
                      catch (err) { showToast((err as Error).message, 'error') }
                    }}>
                      <option value="">Submitted</option>
                      {stages.slice(1).map(o => <option key={o} value={o}>{stageLabel(o)}</option>)}
                    </select>
                  </label>
                ) : !cardApplyUrl && hasSharedPostLink && j.sourceUrl ? (
                  <a className="button btn-compact" href={j.sourceUrl} target="_blank" rel="noreferrer" aria-label={`View shared post for ${j.role} at ${j.company}`}>
                    <ExternalLink size={14} />Shared post
                  </a>
                ) : cardApplyUrl ? (
                  <a className="button btn-compact" href={cardApplyUrl} target="_blank" rel="noreferrer" aria-label={`Apply to ${j.role} at ${j.company}`}>
                    <ExternalLink size={14} />Apply
                  </a>
                ) : (
                  <CvBuilder key={j.id} jobId={j.id} role={j.role} company={j.company} hasKey={hasKey} compact />
                )}
              </div>
              {missed ? null : unindexed && replace && j.ownerId
                ? <button type="button" className="primary btn-compact" disabled={!!busy} onClick={() => reextract(j.id)}>{busy === j.id ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}{busy === j.id ? 'Re-indexing…' : 'Re-index'}</button>
                : ['QUEUED', 'PICKED'].includes(l.status)
                  ? <button type="button" className="primary btn-compact" disabled={!!busy} onClick={() => change(j.id, 'APPLIED')}>{busy === j.id ? <Loader2 size={14} className="spin" /> : <Check size={14} />}Mark applied</button>
                  : l.status === 'APPLIED'
                    ? <button type="button" className="stitch-applied-pill" disabled={!!busy} onClick={() => change(j.id, 'QUEUED')} title="Click to requeue">{busy === j.id ? <Loader2 size={13} className="spin" /> : <Check size={13} />}Applied</button>
                    : <button type="button" className="btn-compact" disabled={!!busy} onClick={() => change(j.id, 'QUEUED')}>{busy === j.id && <Loader2 size={14} className="spin" />}Requeue</button>}
            </div>
          </SwipeCard>
        })}
      </div>
    )}
    {applying && !expired(applying) && <SiteApply key={applying.jobLead.id} lead={applying} saveDraft={(subject,message)=>replace?.({...applying,coldEmailSubject:subject,coldEmailBody:message})} close={() => setApplying(null)} markApplied={() => {
      update(applying.jobLead.id,'APPLIED'); setApplying(null); showToast('Marked as applied. Find it in Applied.', 'success')
    }} done={() => {
      update(applying.jobLead.id,'APPLIED'); setApplying(null); showToast('Application submitted. Find it in Applied.', 'success')
    }}/>}
    {detailLead && <Dialog title={detailLead.jobLead.role} subtitle={detailLead.jobLead.company + (detailLead.jobLead.location ? ' · ' + detailLead.jobLead.location : '')} close={() => { setDetailId(''); if (pasteId === detailLead.jobLead.id) setPasteId('') }} busy={!!busy}>
      <div className="lead-detail-modal">
        <LeadDetailView
          key={detailLead.jobLead.id}
          lead={detailLead}
          isExpired={expired(detailLead)}
          hasKey={hasKey}
          candidateSkills={candidateSkills}
          busy={busy}
          onChangeStatus={change}
          onReextract={replace ? reextract : undefined}
          onRemove={remove ? deleteLead : undefined}
          onAddSkill={onAddSkill ? skill => onAddSkill(skill, detailLead.jobLead.id) : undefined}
          onCopy={copy}
          replace={replace}
          open={() => { setDetailId(''); setApplying(detailLead) }}
        />
        {pasteId === detailLead.jobLead.id && replace && <CaptionPasteForm busy={!!busy} text={pasteText} setText={setPasteText} onSubmit={() => void reextract(detailLead.jobLead.id, pasteText.trim())}/>}
      </div>
    </Dialog>}
  </>
}
