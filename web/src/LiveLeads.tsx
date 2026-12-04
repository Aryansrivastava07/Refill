import { useEffect, useState } from 'react'
import { request } from './lib/api'
type Listing = { id: string, role: string, company: string, location: string, sourceType: string, sourceUrl: string | null, applyUrl: string, attribution: string | null }
export type Lead = { status: string, matchScore: number, matchReason: string | null, coldEmailSubject: string | null, coldEmailBody: string | null, referralDmBody: string | null, jobLead: Listing & { eligibility: string | null, deadline: string | null, recruiterEmail: string | null, skills: string[], workMode: string, experienceLevel: string, linkStatus: string } }
function Links({job, expired = false}: {job: Listing, expired?: boolean}) {
  return <div className="actions">{job.sourceUrl && <a className="textlink" href={job.sourceUrl} target="_blank" rel="noreferrer">{job.attribution ? 'Source · ' + job.attribution : 'View source'}</a>}{job.applyUrl && !expired && <a className="button" href={job.applyUrl} target="_blank" rel="noreferrer">Apply on portal</a>}</div>
}
export function PublicJobs() {
  const [rows, setRows] = useState<Listing[]>([])
  const [more, setMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  async function load(after?: string) {
    setLoading(true); setError('')
    try {
      const page = await request<Listing[]>('discovery' + (after ? '?after=' + encodeURIComponent(after) : ''))
      setRows(old => after ? [...old,...page] : page); setMore(page.length === 100)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load roles.') } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])
  return <main className="workspace"><div className="workspace-title"><h1>Open roles</h1></div><div className="personal-leads">{rows.map(j => <article key={j.id} className="panel"><small>{j.sourceType}</small><h2>{j.role}</h2><p>{j.company} · {j.location}</p><Links job={j}/></article>)}</div>{error && <p role="alert">{error}</p>}{loading ? <p>Loading roles…</p> : more || error ? <button onClick={() => load(rows.at(-1)?.id)}>{error ? 'Retry' : 'More roles'}</button> : !rows.length && <p>No open roles yet. <a href="#queue" className="textlink">Explore the sample queue</a></p>}</main>
}
export function LiveLeads({leads, queue, update}: {leads: Lead[], queue: boolean, update: (id: string,status: string) => void}) {
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState('')
  const [selected,setSelected] = useState('')
  const [filters,setFilters] = useState<Record<string,string>>({})
  const fields = (l: Lead): Record<string,string> => ({Status:l.status, Source:l.jobLead.sourceType, 'Work mode':l.jobLead.workMode, Experience:l.jobLead.experienceLevel})
  const expired = (l: Lead) => l.jobLead.linkStatus === 'EXPIRED' || Boolean(l.jobLead.deadline && Date.parse(l.jobLead.deadline) < Date.now())
  const rows = leads.filter(l => queue ? l.status === 'QUEUED' && !expired(l) : Object.entries(filters).every(([k,v]) => !v || fields(l)[k] === v))
  const current = rows.find(l => l.jobLead.id === selected) ?? rows[0]
  const cards = queue && current ? [current] : rows
  async function change(id: string,status: string) {
    setBusy(id); setNotice('')
    try { await request('workspace/leads/' + id,'PATCH',{status}); update(id,status); setNotice('Lead status updated.') }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Update failed.') } finally { setBusy('') }
  }
  async function copy(text: string) { try { await navigator.clipboard.writeText(text); setNotice('Draft copied.') } catch { setNotice('Select the draft and copy it manually.') } }
  return <>{!queue && leads.length > 0 && <div className="filters">{Object.keys(fields(leads[0])).map(k => <label key={k}>{k}<select value={filters[k] || ''} onChange={e => setFilters({...filters,[k]:e.target.value})}><option value="">All</option>{[...new Set(leads.map(l => fields(l)[k]))].map(v => <option key={v}>{v}</option>)}</select></label>)}</div>}
    {notice && <p role="status">{notice}</p>}{!rows.length && <p className="key-hint">{Object.values(filters).some(Boolean) && !queue ? <button onClick={() => setFilters({})}>Clear filters</button> : 'No leads here yet. Add a Reel or job URL to get started.'}</p>}
    <div className={queue && current ? 'queue-grid' : ''}>{queue && current && <aside className="list panel" aria-label="Ranked opportunities"><div className="list-heading">Up next <span>{rows.length}</span></div>
      {rows.map(l => <button key={l.jobLead.id} className={'job-row' + (current === l ? ' active' : '')} aria-pressed={current === l} onClick={() => setSelected(l.jobLead.id)}><span><strong>{l.jobLead.role}</strong><small>{l.jobLead.company}</small></span><b>{l.matchScore}%</b></button>)}</aside>}
    <div className="personal-leads">{cards.map(l => { const j = l.jobLead; const gmail = new URLSearchParams({view:'cm',to:j.recruiterEmail || '',su:l.coldEmailSubject || '',body:l.coldEmailBody || ''}); return <article key={j.id} className="panel">
      <div className="spread"><small>{j.sourceType.replaceAll('_',' ')}</small><span className="badge">{expired(l) ? 'Expired' : j.linkStatus === 'OPEN' ? 'Verified open' : 'Unverified'}</span></div>
      <h2>{j.role}</h2><p>{j.company} · {j.location || 'Location unspecified'}</p><p>{l.matchScore}% match · {l.matchReason || 'Awaiting ranking'}</p>
      <dl>{Object.entries({Status:l.status,Eligibility:j.eligibility,Deadline:j.deadline?.slice(0,10),Recruiter:j.recruiterEmail,Skills:j.skills.join(', '),'Work mode':j.workMode,Experience:j.experienceLevel}).map(([k,v]) => v && v !== 'UNKNOWN' && <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <Links job={j} expired={expired(l)}/>{l.coldEmailBody && <><details><summary>Review outreach</summary><strong>{l.coldEmailSubject}</strong><p className="draft">{l.coldEmailBody}</p>{l.referralDmBody && <><h3>Referral message</h3><p className="draft">{l.referralDmBody}</p></>}</details>
      <div className="actions"><a className="button" target="_blank" rel="noreferrer" href={'https://mail.google.com/mail/?'+gmail}>Open in Gmail</a><button onClick={() => copy(l.coldEmailBody!)}>Copy email</button>{l.referralDmBody && <button onClick={() => copy(l.referralDmBody!)}>Copy referral DM</button>}</div></>}
      <div className="decision">{Object.entries(l.status === 'QUEUED' ? {APPLIED:'Mark applied',SKIPPED:'Skip',SNOOZED:'Snooze 24h'} : {QUEUED:'Return to queue'}).map(([status,label]) => <button key={status} disabled={!!busy} onClick={() => change(j.id,status)}>{label}</button>)}</div></article> })}</div></div></>
}
