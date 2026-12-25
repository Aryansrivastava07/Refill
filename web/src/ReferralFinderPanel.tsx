import { useEffect, useMemo, useState } from 'react'
import { Clipboard, ExternalLink, Loader2, MapPin, MessageSquareText, RefreshCw, Search, UserCheck, Users } from 'lucide-react'
import { ApiError, request } from './lib/api'
import { showToast } from './Toast'

export type ContactCategory = 'MANAGER' | 'PEER' | 'RECRUITER' | 'EMPLOYEE'

export interface ReferralContact {
  id: string
  name: string
  headline: string
  company: string
  location: string
  category: ContactCategory
  linkedinUrl: string | null
  linkedinSearchUrl: string
  githubUrl?: string
  avatarUrl?: string
  source: 'google_grounded' | 'github'
  verifiedProfileUrl: boolean
  matchReason: string
  connectNote: string
  dmMessage: string
}

export interface ReferralSearchLink {
  id: 'managers' | 'peers' | 'recruiters' | 'xray'
  label: string
  description: string
  url: string
}

export interface ReferralSearchResult {
  company: string
  role: string
  location: string
  contacts: ReferralContact[]
  searchLinks: ReferralSearchLink[]
  sourcesUsed: string[]
  notice?: string
  defaultNote: string
  defaultDm: string
}

const sessionCache = new Map<string, ReferralSearchResult>()

const CATEGORY_LABELS: Record<ContactCategory, string> = {
  MANAGER: 'Hiring manager',
  PEER: 'Peer referrer',
  RECRUITER: 'Recruiter',
  EMPLOYEE: 'Team member',
}

function cacheKey(personal: boolean, company: string, role: string, location: string) {
  return `${personal ? 'ws' : 'pub'}|${company.trim().toLowerCase()}|${role.trim().toLowerCase()}|${location.trim().toLowerCase()}`
}

function buildClientFallbackLinks(company: string, role: string, location = ''): ReferralSearchLink[] {
  const cleanCompany = company.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || company
  const locPart = location ? ` ${location.split(/[,/]/)[0]?.trim() || ''}` : ''
  return [
    {
      id: 'managers',
      label: 'Hiring Managers',
      description: `Engineering Managers & Tech Leads at ${cleanCompany}`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${cleanCompany}" ("Engineering Manager" OR "Tech Lead" OR "Hiring Manager")${locPart}`)}`,
    },
    {
      id: 'peers',
      label: 'Peer Referrers',
      description: `Engineers at ${cleanCompany} in similar teams`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${cleanCompany}" "${role}"${locPart}`)}`,
    },
    {
      id: 'recruiters',
      label: 'Recruiters / TA',
      description: `Technical Recruiters hiring for ${cleanCompany}`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${cleanCompany}" ("Recruiter" OR "Talent Acquisition")${locPart}`)}`,
    },
    {
      id: 'xray',
      label: 'Google X-Ray',
      description: `Indexed LinkedIn profiles at ${cleanCompany}`,
      url: `https://www.google.com/search?q=${encodeURIComponent(`site:linkedin.com/in "${cleanCompany}" ("Engineering Manager" OR "Recruiter" OR "${role}")`)}`,
    },
  ]
}

function ContactAvatar({ name, avatarUrl }: { name: string, avatarUrl?: string }) {
  const [failed, setFailed] = useState(false)
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('') || 'L'
  if (avatarUrl && !failed) {
    return <img className="referral-avatar" src={avatarUrl} alt="" loading="lazy" onError={() => setFailed(true)}/>
  }
  return <span className="referral-avatar referral-avatar-fallback" aria-hidden="true">{initials}</span>
}

export function ReferralFinderPanel({
  jobId,
  company,
  role,
  location = '',
  personal = false,
  autoLoad = true,
  onCopy,
}: {
  company: string
  role: string
  location?: string
  jobId?: string
  personal?: boolean
  autoLoad?: boolean
  onCopy?: (text: string) => Promise<void> | void
}) {
  const [college, setCollege] = useState('')
  const key = cacheKey(personal, company, role, location)
  const [data, setData] = useState<ReferralSearchResult | null>(() => sessionCache.get(key) ?? null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<'ALL' | ContactCategory>('ALL')

  async function runLookup(refresh = false, signal?: { cancelled: boolean }) {
    setLoading(true)
    setError('')
    try {
      const endpoint = personal ? 'workspace/referrals/search' : 'discovery/referrals'
      const result = await request<ReferralSearchResult>(endpoint, 'POST', {
        company,
        role,
        location: location || undefined,
        ...(personal && college.trim() ? { college: college.trim() } : {}),
        ...(refresh ? { refresh: true } : {}),
      })
      if (signal?.cancelled) return
      if (!personal) sessionCache.set(key, result)
      setData(result)
      setFilter('ALL')
    } catch (err) {
      if (signal?.cancelled) return
      const msg = err instanceof ApiError ? err.message : 'Unable to fetch LinkedIn profiles right now.'
      setError(msg)
    } finally {
      if (!signal?.cancelled) setLoading(false)
    }
  }

  useEffect(() => {
    const existing = sessionCache.get(key)
    if (existing) {
      setData(existing)
      setFilter('ALL')
      setError('')
      setLoading(false)
      return
    }
    setData(null)
    setError('')
    if (!autoLoad) return
    const signal = { cancelled: false }
    void runLookup(false, signal)
    return () => { signal.cancelled = true }
  }, [key, autoLoad])

  async function handleCopy(text: string, label: string) {
    if (onCopy) {
      await onCopy(text)
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      showToast(`${label} copied.`, 'success')
    } catch {
      showToast('Copy blocked by browser permissions.', 'error')
    }
  }

  const counts = useMemo(() => {
    const contacts = data?.contacts || []
    return {
      ALL: contacts.length,
      MANAGER: contacts.filter(c => c.category === 'MANAGER').length,
      PEER: contacts.filter(c => c.category === 'PEER').length,
      RECRUITER: contacts.filter(c => c.category === 'RECRUITER').length,
      EMPLOYEE: contacts.filter(c => c.category === 'EMPLOYEE').length,
    }
  }, [data])

  const visibleContacts = useMemo(() => {
    const contacts = data?.contacts || []
    return filter === 'ALL' ? contacts : contacts.filter(c => c.category === filter)
  }, [data, filter])

  const searchLinks = data?.searchLinks?.length
    ? data.searchLinks
    : buildClientFallbackLinks(company, role, location)

  return <section className="referral-finder" aria-label="LinkedIn referral contacts">
    {personal && <form className="home-switch" onSubmit={e => { e.preventDefault(); void runLookup(true) }}>
      <input type="text" placeholder="College or university" aria-label="College or university" maxLength={120}
        value={college} onChange={e => setCollege(e.target.value)}/>
      <button disabled={loading} className="btn-compact">Prioritize alumni</button>
      {college.trim() && <a target="_blank" rel="noreferrer" href={'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(company + ' ' + college.trim())}>Search alumni</a>}
    </form>}
    <div className="spread referral-head">
      <div>
        <h3><Users size={16} aria-hidden="true"/> Find referral people on LinkedIn</h3>
        <p className="muted referral-sub">Managers, peers &amp; recruiters at {company} you can ask for a referral.</p>
      </div>
      <div className="actions compact">
        <button type="button" className="btn-compact" disabled={loading} onClick={() => void runLookup(Boolean(data))}>
          {loading ? <Loader2 className="spin" size={14}/> : <RefreshCw size={14}/>}
          {loading ? 'Searching…' : data ? 'Refresh' : 'Find people'}
        </button>
      </div>
    </div>

    {loading && !data && (
      <div className="loader-inline referral-status" role="status">
        <Loader2 className="spin" size={16}/>
        <span>Finding engineering managers, peers &amp; recruiters at {company}…</span>
      </div>
    )}

    {error && <p className="referral-notice" role="alert">{error}</p>}
    {!error && data?.notice && <p className="referral-notice">{data.notice}</p>}

    {!!data?.contacts.length && <>
      <div className="referral-filters" role="group" aria-label="Filter contacts by role">
        {(['ALL', 'MANAGER', 'PEER', 'RECRUITER', 'EMPLOYEE'] as const)
          .filter(cat => cat === 'ALL' || counts[cat] > 0)
          .map(cat => (
            <button
              key={cat}
              type="button"
              className="btn-compact referral-filter-btn"
              aria-pressed={filter === cat}
              onClick={() => setFilter(cat)}
            >
              {cat === 'ALL' ? 'All' : CATEGORY_LABELS[cat]} ({counts[cat]})
            </button>
          ))}
      </div>

      <ul className="referral-contact-list">
        {visibleContacts.map(c => (
          <li key={c.id} className="referral-person-card">
            <div className="referral-person-top">
              <ContactAvatar name={c.name} avatarUrl={c.avatarUrl}/>
              <div className="referral-person-meta">
                <div className="referral-person-title">
                  <strong>{c.name}</strong>
                  <span className="stitch-cat-pill">
                    {CATEGORY_LABELS[c.category]}
                  </span>
                  {c.verifiedProfileUrl && (
                    <span className="stitch-verified-pill" title="Direct verified LinkedIn profile URL">
                      <UserCheck size={11} aria-hidden="true"/> LinkedIn
                    </span>
                  )}
                </div>
                <p className="referral-headline">{c.headline}</p>
                {(c.location || c.matchReason) && (
                  <p className="referral-meta-row">
                    {c.location && <span><MapPin size={12} aria-hidden="true"/> {c.location}</span>}
                    <span>{c.matchReason}</span>
                  </p>
                )}
              </div>
              <div className="referral-person-actions">
                {c.linkedinUrl
                  ? <a className="stitch-btn-outline stitch-btn-sm" href={c.linkedinUrl} target="_blank" rel="noreferrer"><ExternalLink size={13}/>LinkedIn Profile</a>
                  : <a className="stitch-btn-outline stitch-btn-sm" href={c.linkedinSearchUrl} target="_blank" rel="noreferrer"><Search size={13}/>Find on LinkedIn</a>}
                {c.githubUrl && (
                  <a className="stitch-btn-outline stitch-btn-sm" href={c.githubUrl} target="_blank" rel="noreferrer"><ExternalLink size={13}/>GitHub</a>
                )}
                <button type="button" className="stitch-btn-primary pill-btn stitch-btn-sm" title="Copy personalized <=295 char LinkedIn connection note" onClick={() => void handleCopy(c.connectNote, 'Connect note')}>
                  <Clipboard size={13}/>Copy Connect Note
                </button>
                <button type="button" className="stitch-btn-outline stitch-btn-sm" title="Copy personalized LinkedIn referral DM" onClick={() => void handleCopy(c.dmMessage, 'Referral DM')}>
                  <MessageSquareText size={13}/>DM
                </button>
                {jobId && c.linkedinUrl && <button className="stitch-btn-outline stitch-btn-sm" type="button" onClick={async () => {
                  if (!window.confirm('Record a LinkedIn request you already sent to ' + c.name + '?')) return
                  try {
                    await request('workspace/career/referrals/' + jobId,'POST',{ url:c.linkedinUrl, message:c.dmMessage })
                    showToast('Tracked in Referrals.', 'success')
                  } catch (e) { showToast((e as Error).message, 'error') }
                }}>Log sent DM</button>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>}

    <div className="referral-search-box">
      <div className="spread">
        <span className="referral-search-title">Direct LinkedIn people searches</span>
        {data?.defaultNote && (
          <button type="button" className="btn-compact" onClick={() => void handleCopy(data.defaultNote, 'General connect note')}>
            <Clipboard size={13}/>Copy quick note
          </button>
        )}
      </div>
      <div className="referral-links-row">
        {searchLinks.map(link => (
          <a key={link.id} className="button btn-compact" href={link.url} target="_blank" rel="noreferrer" title={link.description}>
            <Search size={13}/>{link.label}
          </a>
        ))}
      </div>
    </div>
  </section>
}
