import { useEffect, useState, type FormEvent } from 'react'
import { BriefcaseBusiness, Mail, Search, ShieldCheck } from 'lucide-react'
import { request } from './lib/api'
import { showToast } from './Toast'
import { dateLabel, JobTile, splitList, type Job } from './Insights'

type Card = { id: string; alias: string; headline: string; location: string; skills: string[]; years: number; summary: string }
type Employer = { id: string; company: string; name: string; website: string; status: string }
type Opening = { id: string; job: Job; invitations: { id: string; cardId: string; card: { alias: string }; status: string; contact: string | null }[] }
type Data = {
  card: Card & { visible: boolean; blocked: string[] } | null
  recruiter: Employer | null
  reviews: (Employer & { user: { email: string } })[] | null
  jobs: Job[]
  openings: Opening[]
  invitations: { id: string; message: string; status: string; contact: string | null; opening: { job: Job; recruiter: Employer } }[]
}
const root = 'workspace/marketplace'
function inputs(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string,string>
}
const active = (j: Job) => j.linkStatus === 'OPEN' && !!j.deadline && Date.parse(j.deadline) > Date.now()

export function Marketplace({ email }: { email: string }) {
  const [data, setData] = useState<Data>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('Jobs')
  const [query, setQuery] = useState('')
  const [openingId, setOpeningId] = useState('')
  const [results, setResults] = useState<(Card & { overlap: string[] })[]>()
  const load = async () => setData(await request<Data>(root))
  useEffect(() => { void load().catch(e => setError(e.message)) }, [])
  async function mutate(path: string, method: string, value?: unknown) {
    setBusy(true)
    setError('')
    try {
      await request(root + path, method, value)
      await load()
      showToast('Saved.', 'success')
      return true
    } catch (e) { showToast((e as Error).message, 'error'); return false }
    finally { setBusy(false) }
  }
  if (!data) return <p role="status">{error || 'Loading marketplace…'}</p>
  const { card, recruiter, jobs, openings, invitations, reviews } = data
  const available = openings.filter(o => active(o.job))
  const selected = available.find(o => o.id === openingId) || available[0]
  const visible = jobs.filter(j => [j.role,j.location,j.company,...j.skills || []].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const pending = invitations.filter(i => i.status === 'pending' && active(i.opening.job)).length
  return <div className="career-stack">
    <nav aria-label="Marketplace" className="home-switch">
      {['Jobs','My card','Invitations','Recruiting', ...(reviews ? ['Review access'] : [])].map(name =>
        <button key={name} className="btn-compact" aria-pressed={tab === name} onClick={() => setTab(name)}>
          {name}{name === 'Invitations' && pending ? ' (' + pending + ')' : ''}
        </button>)}
    </nav>
    {tab === 'Jobs' && <>
      <div className="spread">
        <h2>Employer openings</h2>
        <input type="search" aria-label="Search employer openings" placeholder="Role, company, skill or city" value={query} onChange={e => setQuery(e.target.value)}/>
      </div>
      {!visible.length && <div className="panel empty"><BriefcaseBusiness/><h3>{jobs.length ? 'No matching roles' : 'No active employer postings yet'}</h3>
        <a href="#discover" className="button">Explore all open roles</a></div>}
      <div className="stitch-leads-grid">{visible.map(job => <JobTile job={job} key={job.id}/>)}</div>
    </>}
    {tab === 'My card' && <div className="career-columns">
      <form key={String(card?.visible)} className="panel career-box" onSubmit={e => {
        const v = inputs(e)
        void mutate('/card','PUT',{ ...v, visible: !!v.visible, blocked: splitList(v.blocked), skills: splitList(v.skills), years: Number(v.years) })
      }}>
        <h2>Candidate card</h2>
        <p>Approved recruiters can search the details you publish here. Leave out private contact information. Your email is shared only when you accept an invitation. Hiding your card or blocking an employer closes the affected invitations and removes access to your email.</p>
        <label>Display name or alias<input name="alias" required maxLength={120} defaultValue={card?.alias}/></label>
        <label>Role headline<input name="headline" required maxLength={120} defaultValue={card?.headline}/></label>
        <label>Location<input name="location" required maxLength={120} defaultValue={card?.location}/></label>
        <label>Years of experience<input type="number" name="years" required min={0} max={80} defaultValue={card?.years ?? 0}/></label>
        <label>Skills, separated by commas<input name="skills" defaultValue={card?.skills.join(', ')}/></label>
        <label>Highlights<textarea name="summary" maxLength={900} rows={4} defaultValue={card?.summary}/></label>
        <label>Hide from companies<input name="blocked" placeholder="Exact names, separated by commas" defaultValue={card?.blocked.join(', ')}/></label>
        <label className="career-check"><input type="checkbox" name="visible" defaultChecked={card?.visible}/>Allow approved recruiters to find this card</label>
        <button className="primary" disabled={busy}>Save visibility and card</button>
      </form>
      <article className="panel career-box">
        <small>{card?.visible ? 'Published' : 'Private'}</small>
        <h2>{card?.alias || 'Your saved preview'}</h2>
        {card ? <><strong>{card.headline}</strong><span>{card.location} · {card.years} years</span>
          <p>{card.skills.join(' · ')}</p><p>{card.summary}</p></> : <p>Choose what recruiters can see. You can keep the card private while editing it.</p>}
        {card?.visible && <button disabled={busy} onClick={() => {
          const { alias, headline, location, skills, years, summary, blocked } = card
          void mutate('/card', 'PUT', { alias, headline, location, skills, years, summary, blocked, visible: false })
        }}>Hide card now</button>}
      </article>
    </div>}
    {tab === 'Invitations' && <>
      {!invitations.length && <p className="panel">No invitations yet. Publish your candidate card to be discoverable.</p>}
      {invitations.map(({ id, opening: { job, recruiter: r }, status, message }) =>
        <article key={id} className="panel career-box">
          <small>{status} · {r.name} at <a className="textlink" href={r.website} target="_blank" rel="noreferrer">{job.company}</a></small>
          <h2>{job.role}</h2><p>{message}</p>
          {active(job) ? <a className="textlink" target="_blank" rel="noreferrer" href={job.applyUrl}>View job</a> : <small>Applications closed</small>}
          {status === 'pending' && <div className="actions">
            {active(job) && card?.visible && <button className="primary" disabled={busy} onClick={() => mutate('/invitations/' + id,'PATCH',{accept:true})}>Accept and share {email}</button>}
            <button disabled={busy} onClick={() => mutate('/invitations/' + id,'PATCH',{accept:false})}>Decline</button>
          </div>}
          {status === 'accepted' && <button disabled={busy} onClick={() => mutate('/invitations/' + id,'PATCH',{accept:false})}>Withdraw email access</button>}
        </article>)}
    </>}
    {tab === 'Recruiting' && (!recruiter ? <form className="panel career-box" onSubmit={e => void mutate('/recruiter','POST',inputs(e))}>
      <h2>Request a recruiter account</h2>
      <p>Refill reviewers will see your account email, company, website and name to verify your affiliation before enabling access.</p>
      <label>Your name<input name="name" required maxLength={120}/></label>
      <label>Company<input name="company" required maxLength={120}/></label>
      <label>Company website<input type="url" name="website" placeholder="https://" required/></label>
      <button className="primary" disabled={busy}>Request access</button>
    </form> : recruiter.status !== 'approved' ? <p className="panel">{recruiter.company} · Access request {recruiter.status}</p> : <>
      <h2>{recruiter.company}</h2>
      <details className="panel"><summary>Post an opening</summary>
        <form className="career-box" onSubmit={async e => {
          const form = e.currentTarget
          const v = inputs(e)
          if (await mutate('/openings','POST',{ ...v, skills: splitList(v.skills), deadline: v.deadline + 'T23:59:59+05:30' })) {
            setResults(undefined)
            setOpeningId('')
            form.reset()
          }
        }}>
          <label>Role<input name="role" required maxLength={120}/></label>
          <label>Location<input name="location" required maxLength={120}/></label>
          <label>Skills<input name="skills" placeholder="Separate skills with commas"/></label>
          <label>Compensation<input name="compensation" maxLength={140}/></label>
          <label>Job details<textarea name="summary" required minLength={30} maxLength={4000} rows={5}/></label>
          <label>Application link<input type="url" name="applyUrl" placeholder="https://" required/></label>
          <label>Last application day (IST)<input type="date" name="deadline" required/></label>
          <button className="primary" disabled={busy}>Publish to marketplace and open roles</button>
        </form>
      </details>
      {openings.map(o => <article key={o.id} className="panel career-box">
        <div className="spread"><strong>{o.job.role} · {o.job.location}</strong>
          {active(o.job) ? <button disabled={busy} onClick={() => {
            if (window.confirm('Close this opening for all candidates?')) {
              setResults(undefined); void mutate('/openings/' + o.id,'DELETE')
            }
          }}>Close opening</button> : <span>Closed</span>}</div>
        <small>Posted {dateLabel(o.job.createdAt)} · {o.invitations.length} visible invitations</small>
        {o.invitations.map(i => <div className="spread" key={i.id}><span>{i.card.alias} · {i.status}</span>
          {i.contact && <a className="textlink" href={'mailto:' + encodeURIComponent(i.contact).replace('%40','@')}>{i.contact}</a>}</div>)}
      </article>)}
      {selected && <>
        <form className="panel career-box" onSubmit={async e => {
          const values = inputs(e)
          setBusy(true)
          try { setResults(await request<(Card & { overlap: string[] })[]>(root + '/candidates?' + new URLSearchParams(values))) }
          catch (err) { showToast((err as Error).message,'error') }
          finally { setBusy(false) }
        }}>
          <h2>Find candidates</h2>
          <label>Opening<select disabled={busy} name="opening" value={selected.id} onChange={e => { setOpeningId(e.target.value); setResults(undefined) }}>{available.map(o => <option key={o.id} value={o.id}>{o.job.role} · {o.job.location}</option>)}</select></label>
          <label>Role or skills<input name="q"/></label>
          <label>Location<input name="location"/></label>
          <label>Minimum years<input name="years" type="number" min={0} max={80} defaultValue={0}/></label>
          <button disabled={busy}><Search/>Search candidate cards</button>
        </form>
        {results && !results.length && <p>No discoverable candidates match your search.</p>}
        <div className="stitch-leads-grid">{results?.map(c => <article key={c.id} className="panel career-box">
          <h3>{c.alias} · {c.headline}</h3><small>{c.location} · {c.years} years</small>
          <p>{c.summary}</p><p>{c.skills.join(' · ')}</p>
          {c.overlap.length > 0 && <strong>Matching skills · {c.overlap.join(', ')}</strong>}
          {selected.invitations.some(i => i.cardId === c.id) ? <small>Invitation sent</small> :
            <form className="career-box" onSubmit={e => void mutate('/invitations','POST',{ ...inputs(e), openingId:selected.id, cardId:c.id })}>
              <label>Message for {c.alias}<textarea name="message" required minLength={10} maxLength={1200} rows={3}/></label>
              <button disabled={busy}><Mail/>Send invitation for {selected.job.role}</button>
            </form>}
        </article>)}</div>
      </>}
    </>)}
    {tab === 'Review access' && reviews && <>
      <p>Verify the person and their company affiliation independently before approving. Revoking access closes their openings.</p>
      {reviews.map(r => <article className="panel career-box" key={r.id}>
        <strong>{r.company} · {r.status}</strong><span>{r.name} · {r.user.email}</span>
        <a className="textlink" target="_blank" rel="noreferrer" href={r.website}>{r.website}</a>
        <div className="actions">
          {r.status === 'pending' && <button disabled={busy} onClick={() => mutate('/review/'+r.id,'PATCH',{status:'approved'})}><ShieldCheck/>Approve</button>}
          <button disabled={busy} onClick={() => {
            if (r.status !== 'approved' || window.confirm('Revoke access and close all openings?')) void mutate('/review/'+r.id,'PATCH',{status:'declined'})
          }}>{r.status === 'approved' ? 'Revoke access' : 'Decline'}</button>
        </div>
      </article>)}
    </>}
  </div>
}
