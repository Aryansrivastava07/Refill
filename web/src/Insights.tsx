import { useEffect, useState } from 'react'
import { ArrowUpRight, BookmarkPlus, CalendarClock, Check, ExternalLink, Sparkles } from 'lucide-react'
import { request } from './lib/api'
import { showToast } from './Toast'
import type { Lead } from './LiveLeads'
import { Dialog } from './Dialog'

export type Job = { id: string; company: string; location: string; role: string; applyUrl: string; createdAt: string; compensation?: string; summary?: string; skills?: string[]; deadline?: string; linkStatus?: string }
type Plan = { college: string; followUpDays: number; reminders: boolean; companies: string[] }
type Entry = { appliedAt: string; outcome: string | null; jobLead: Pick<Job, 'id' | 'company' | 'role'> & { sourceType: string; sourceChannel?: string | null; salaryMinLpa?: number | null; salaryMaxLpa?: number | null }; updates: { stage: string; createdAt: string }[] }
type History = { plan: Plan; applications: Entry[]; referrals: { status: string; createdAt: string }[] }
export const splitList = (v: string) => v.split(',').map(x => x.trim()).filter(Boolean)
export const dateLabel = (value: string) => new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
const percent = (n: number, total: number) => total ? Math.round(n * 100 / total) + '%' : '—'
const source = (a: Entry) => a.jobLead.sourceChannel === 'marketplace' ? 'Marketplace' : a.jobLead.sourceType.replaceAll('_', ' ').toLowerCase()
const label = (s: string) => s === 'Not selected' ? 'Rejected' : s

export function JobTile({ job }: { job: Job }) {
  const [state, setState] = useState('Save lead')
  async function save() {
    setState('Saving…')
    try {
      await request('workspace/leads/save', 'POST', { jobLeadId: job.id })
      setState('Saved')
    } catch (e) { setState('Save lead'); showToast((e as Error).message, 'error') }
  }
  return <article className="panel career-box">
    <small>{job.company} · {job.location}</small><h3>{job.role}</h3>
    <p>{[job.compensation, job.skills?.join(', ')].filter(Boolean).join(' · ')}</p>
    {job.summary && <p>{job.summary}</p>}
    <small>Added {dateLabel(job.createdAt)}{job.deadline && ' · Apply by ' + dateLabel(job.deadline)}</small>
    <div className="actions">
      {/^[Hh][Tt][Tt][Pp][Ss]?:\/\//.test(job.applyUrl) && <a className="button primary" target="_blank" rel="noreferrer" href={job.applyUrl}><ExternalLink/>Apply</a>}
      <button disabled={state !== 'Save lead'} onClick={save}><BookmarkPlus/>{state}</button>
    </div>
  </article>
}

export function Watchlist() {
  const [data, setData] = useState<{ companies: string[]; jobs: Job[] }>()
  const [error, setError] = useState('')
  useEffect(() => { request<{ companies: string[]; jobs: Job[] }>('workspace/career/watchlist').then(setData).catch(e => setError(e.message)) }, [])
  return <>
    <div className="spread"><p>{data?.companies.join(' · ') || 'Follow companies to see their open roles here.'}</p>
      <a className="button" href="#account/insights">Edit watchlist <ArrowUpRight/></a></div>
    {error ? <p role="alert">{error}</p> : !data ? <p>Checking openings…</p> : data.jobs.length
      ? <div className="stitch-leads-grid">{data.jobs.map(j => <JobTile key={j.id} job={j}/>)}</div>
      : <p className="muted">No active roles from your watchlist.</p>}
  </>
}

export function summarize(entries: Entry[]) {
  const reached = (entry: Entry, stages: string[]) => stages.includes(entry.outcome || '') || entry.updates.some(u => Date.parse(u.createdAt) >= Date.parse(entry.appliedAt) && stages.includes(u.stage))
  const interviews = entries.filter(a => reached(a, ['Interview'])).length
  const offers = entries.filter(a => reached(a, ['Offer'])).length
  const replies = entries.filter(a => reached(a, ['Interview', 'Offer', 'Not selected', 'Replied'])).length
  return { interviews, offers, replies, total: entries.length }
}

export function Insights() {
  const [data, setData] = useState<History>()
  const [days, setDays] = useState(30)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { request<History>('workspace/career').then(setData).catch(e => setError(e.message)) }, [])
  if (!data) return error ? <p role="alert">{error}</p> : <p role="status">Loading application history…</p>
  const { plan } = data
  const inWindow = (v: string) => !days || Date.parse(v) >= Date.now() - days * 86400000
  const rows = data.applications.filter(a => inWindow(a.appliedAt))
  const refs = data.referrals.filter(r => inWindow(r.createdAt) && r.status !== 'pending')
  const responses = refs.filter(r => ['replied','referred','declined'].includes(r.status)).length
  const { interviews, offers, replies, total } = summarize(rows)
  const salaries = rows.map(a => a.jobLead).flatMap(j => {
    const low = j.salaryMinLpa ?? j.salaryMaxLpa
    const high = j.salaryMaxLpa ?? j.salaryMinLpa
    return low && high ? [(low + high) / 2] : []
  }).sort((a,b) => a-b)
  const mid = Math.floor(salaries.length / 2)
  const median = salaries.length ? (salaries[mid] + salaries[Math.floor((salaries.length - 1)/2)]) / 2 : null
  const sources = Array.from(new Set(rows.map(source))).map(name => ({ name, ...summarize(rows.filter(a => source(a) === name)) }))
    .sort((a,b) => b.total - a.total)
  return <div className="career-stack">
    <div className="home-switch">{[7,30,90,0].map(n => <button key={n} className="btn-compact" aria-pressed={days === n} onClick={() => setDays(n)}>{n ? n + ' days' : 'All time'}</button>)}</div>
    <div className="insight-totals">{[
      ['Applications', total, 'Submitted in this period'], ['Response rate', percent(replies,total), replies + ' recorded responses'],
      ['Interviews', interviews, percent(interviews,total) + ' of applications'], ['Offers', offers, percent(offers,total) + ' of applications'],
      ['Referral replies', percent(responses,refs.length), responses + ' replies from ' + refs.length + ' requests'],
    ].map(([title,n,caption]) => <article key={title} className="panel"><span>{title}</span><strong>{n}</strong><small>{caption}</small></article>)}</div>
    <div className="career-columns">
      <article className="panel career-box">
        <h2>Results by source</h2>
        <small>Bars show applications. The green portion shows recorded replies, interviews, offers or rejections.</small>
        {!rows.length && <p>Mark your first application in <a className="textlink" href="#account/leads">Leads</a> to start tracking.</p>}
        {sources.map(s => <div key={s.name}>
          <div className="spread"><strong className="source-name">{s.name}</strong><span>{s.replies} of {s.total} · {percent(s.replies, s.total)}</span></div>
          <div className="result-track" style={{ width: percent(s.total, sources[0].total) }}><div style={{ width: percent(s.replies,s.total) }}/></div>
          <small>{s.interviews} interviews · {s.offers} offers</small>
        </div>)}
        {median !== null && <><h3>Listed pay</h3>
          <strong>{median.toFixed(1)} LPA median</strong>
          <small>Based on the midpoint of stated salary ranges for {salaries.length} of {total} applications. Actual offers can differ.</small></>}
        <a className="textlink" href="#account/applied">Update application outcomes</a>
        <a className="textlink" href="#account/referrals">Update referral outcomes</a>
      </article>
      <form className="panel career-box" onSubmit={async e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        setBusy(true)
        try {
          const next = await request<Plan>('workspace/career/plan','PUT',{
            college: form.get('college'), companies: splitList(String(form.get('companies'))),
            followUpDays: Number(form.get('days')), reminders: form.has('reminders'),
          })
          setData({ ...data, plan: next })
          showToast('Preferences saved.', 'success')
        } catch (err) { showToast((err as Error).message, 'error') }
        finally { setBusy(false) }
      }}>
        <h2>Search preferences</h2>
        <label>Companies to watch<input name="companies" defaultValue={plan.companies.join(', ')} placeholder="Exact names, separated by commas"/></label>
        <label>College for alumni searches (shared with Gemini when enabled)<input name="college" maxLength={120} defaultValue={plan.college}/></label>
        <label>Follow up after<select name="days" defaultValue={plan.followUpDays}>{[3,5,7].map(n => <option key={n} value={n}>{n} days</option>)}</select></label>
        <label className="career-check"><input type="checkbox" name="reminders" defaultChecked={plan.reminders}/>Daily follow-up reminder after 9 AM IST</label>
        <small>Enable device notifications in <a className="textlink" href="#account/integrations">Settings</a>. Reminders stop when you record a response or follow-up.</small>
        <button className="primary" disabled={busy}><Check/>Save preferences</button>
      </form>
    </div>
    <article className="panel career-box"><h2>Application history</h2>
      <small>Stage changes are recorded from now on. Mark responses manually in Applied.</small>
      {rows.map(a => <details key={a.jobLead.id}>
        <summary>{a.jobLead.company} · {a.jobLead.role} · {label(a.outcome || 'Submitted')}</summary>
        <p>{dateLabel(a.appliedAt)} · Submitted</p>
        {a.updates.filter(u => Date.parse(u.createdAt) >= Date.parse(a.appliedAt)).map((u,i) => <p key={i}>{dateLabel(u.createdAt)} · {label(u.stage)}</p>)}
      </details>)}
    </article>
  </div>
}

export function InterviewPrep({ lead }: { lead: Lead }) {
  type Prep = { matched: string[]; gaps: string[]; questions: string[]; ai: boolean }
  const [prep, setPrep] = useState<Prep>()
  const [busy, setBusy] = useState(false)
  return <section className="career-box">
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true)
      try { setPrep(await request<Prep>('workspace/career/coach/' + lead.jobLead.id, 'POST', { action: 'interview' })) }
      catch (e) { showToast((e as Error).message,'error') }
      finally { setBusy(false) }
    }}><Sparkles/>{busy ? 'Preparing…' : 'Prepare for interview'}</button>
    {prep && <>
      <strong>Skills in your profile</strong><p>{prep.matched.join(', ') || 'No exact skill matches yet.'}</p>
      <strong>Skills to review</strong><p>{prep.gaps.join(', ') || 'No additional listed skills.'}</p>
      <h3>{prep.ai ? 'AI practice questions' : 'Practice questions'}</h3>
      {prep.questions.map((q,i) => <p key={i}>{i+1}. {q}</p>)}
    </>}
  </section>
}

export function FollowUpEditor({ lead, recorded }: { lead: Lead; recorded: () => void }) {
  const j = lead.jobLead
  const [open,setOpen] = useState(false)
  const [busy,setBusy] = useState(false)
  const [body,setBody] = useState('Hello ' + j.company + ' team,\n\nI applied for the ' + j.role + ' role' +
    (lead.appliedAt ? ' on ' + dateLabel(lead.appliedAt) : '') + '. I’m still interested and would appreciate an update on next steps. Is there anything else I can share?\n\nThank you!')
  const query = new URLSearchParams({ view: 'cm', to: j.recruiterEmail || '', su: 'Following up on my ' + j.role + ' application', body })
  return <>
    <button className="btn-compact" onClick={() => setOpen(true)}><CalendarClock size={14}/>Follow up</button>
    {open && <Dialog title="Follow up" subtitle={j.role + ' · ' + j.company} close={() => setOpen(false)} busy={busy}>
      <div className="career-box">
        <p>{j.recruiterEmail || 'Add the recipient in Gmail or copy the note to your original conversation.'}</p>
        <textarea aria-label="Follow-up message" rows={8} maxLength={4000} value={body} disabled={busy} onChange={e => setBody(e.target.value)}/>
        <div className="actions">
          <button disabled={busy} onClick={async () => {
            setBusy(true)
            try { setBody((await request<{body:string}>('workspace/career/coach/' + j.id,'POST',{ action:'followup', body })).body) }
            catch (e) { showToast((e as Error).message, 'error') }
            finally { setBusy(false) }
          }}><Sparkles/>Rephrase with AI</button>
          <button onClick={() => navigator.clipboard.writeText(body).then(() => showToast('Copied.', 'success')).catch(() => showToast('Copy failed.', 'error'))}>Copy</button>
          <a className="button" target="_blank" rel="noreferrer" href={'https://mail.google.com/mail/?' + query}>Open Gmail draft</a>
        </div>
        <small>Send the message yourself, then record the follow-up here.</small>
        <button className="primary" disabled={busy} onClick={async () => {
          setBusy(true)
          try {
            await request('workspace/leads/' + j.id + '/outcome','PATCH',{ outcome: 'Followed up' })
            setOpen(false); recorded()
          } catch (e) { showToast((e as Error).message, 'error') }
          finally { setBusy(false) }
        }}>Mark followed up</button>
      </div>
    </Dialog>}
  </>
}
