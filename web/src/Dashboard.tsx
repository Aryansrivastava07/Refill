import { useEffect, useState } from 'react'
import { Watchlist } from './Insights'
import { ArrowUpRight, Bell, ExternalLink, Plus } from 'lucide-react'
import type { Lead } from './LiveLeads'
import { request } from './lib/api'
import { showToast } from './Toast'

export const stages = ['Submitted', 'Followed up', 'Replied', 'Interview', 'Offer', 'Not selected']
export const stageLabel = (stage: string) => stage === 'Not selected' ? 'Rejected' : stage
export const stageOf = (lead: Lead) => lead.outcome || 'Submitted'
export const due = (lead: Lead, now: number) => lead.status === 'APPLIED' && !lead.outcome &&
  !!lead.appliedAt && Date.parse(lead.appliedAt) <= now - (lead.followUpDays ?? 5) * 86400000
const istDay = (time: number) => Math.floor((time + 19800000) / 86400000)
export function inFeed(lead: Lead, feed: string, now: number) {
  if (feed === 'Hidden' || feed === 'Watchlist') return false
  if (feed === 'Follow-ups') return due(lead, now)
  if (feed === 'Pending') return lead.status === 'PICKED'
  if (feed === 'Tracker') return lead.status === 'APPLIED'
  if (lead.status !== 'QUEUED') return false
  if (feed === 'Today') return istDay(Date.parse(lead.jobLead.createdAt || '')) === istDay(now)
  return true
}

type Post = { url: string; title: string; description: string; firstSeenAt: string }
type Referral = { id: string; company: string; role: string; status: string }

export function Dashboard({ leads, feed, select, now }: {
  leads: Lead[]; feed: string; select: (feed: string) => void; now: number
}) {
  const [refs, setRefs] = useState<Referral[]>()
  const [posts, setPosts] = useState<Post[]>()
  const [postQuery, setPostQuery] = useState('')
  const [source, setSource] = useState('')
  const [hours, setHours] = useState(0)
  const filteredPosts = posts?.filter(post =>
    (!source || (post.url.startsWith('https://t.me/') ? 'telegram' : 'linkedin') === source) &&
    (!hours || Date.parse(post.firstSeenAt) >= now - hours * 3600000) &&
    (post.title + ' ' + post.description).toLowerCase().includes(postQuery.trim().toLowerCase()))
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState('')
  const [saved, setSaved] = useState<string[]>([])
  useEffect(() => {
    request<Referral[]>('workspace/referral-history').then(setRefs).catch(() => setFailed(true))
    request<Post[]>('workspace/hiring-posts').then(setPosts).catch(() => setFailed(true))
  }, [])
  async function capture(post: Post) {
    setSaving(post.url)
    try {
      await request('workspace/leads', 'POST', { url: post.url, text: post.title + '\n' + post.description })
      setSaved(prev => [...prev, post.url])
      showToast('Saved to Social leads.', 'success')
    } catch (err) { showToast((err as Error).message, 'error') }
    finally { setSaving('') }
  }
  return <section className="home-overview" aria-label="Workspace overview">
    <div className="home-metrics">
      {['Today', 'Pending', 'Follow-ups', 'Tracker'].map((key, i) =>
        <button key={key} aria-pressed={feed === key} onClick={() => select(key)}>
          <span>{['New today', 'Pending applications', 'Follow-ups due', 'Applications'][i]}</span>
          <strong>{leads.filter(l => inFeed(l, key, now)).length}</strong>
          <small>{['Since midnight IST', 'Picked for review', (leads[0]?.followUpDays ?? 5) + ' days with no update', 'Track outcomes'][i]}</small>
        </button>)}
      <a href="#account/referrals"><span>Referrals <ArrowUpRight size={15}/></span>
        <strong>{refs?.length ?? '-'}</strong><small>{refs?.[0]?.company || 'Request history'}</small></a>
    </div>
    <div className="home-switch">
      <button className="btn-compact" aria-pressed={feed === 'Fresh'} onClick={() => select('Fresh')}>Fresh jobs</button>
      <button className="btn-compact" aria-pressed={feed === 'Hidden'} onClick={() => select('Hidden')}>Hidden jobs {posts ? '(' + posts.length + ')' : ''}</button>
      <button className="btn-compact" aria-pressed={feed === 'Watchlist'} onClick={() => select('Watchlist')}>Watchlist</button>
      <a href="#account/insights">Insights <ArrowUpRight size={15}/></a>
      <a href="#account/marketplace">Marketplace <ArrowUpRight size={15}/></a>
      <a href="#account/integrations"><Bell size={15}/> Match alerts</a>
    </div>
    {failed && <p role="alert">Some dashboard data could not load. Refresh to retry.</p>}
    {feed !== 'Hidden' && <h2>{feed === 'Fresh' ? 'Newest matches' : feed}</h2>}
    {feed === 'Watchlist' && <Watchlist/>}
    {feed === 'Hidden' && <>
      <h2>Public hiring posts</h2>
      <div className="home-switch">
        <input type="search" placeholder="Search hiring posts" aria-label="Search hiring posts" value={postQuery} onChange={e => setPostQuery(e.target.value)}/>
        <select aria-label="Post source" value={source} onChange={e => setSource(e.target.value)}>
          <option value="">All sources</option><option value="linkedin">LinkedIn</option><option value="telegram">Telegram</option>
        </select>
        <select aria-label="Discovered within" value={hours} onChange={e => setHours(Number(e.target.value))}>
          <option value={0}>Last 30 days</option>
          {[1,3,6,24,168].map(h => <option key={h} value={h}>{h === 168 ? 'Last 7 days' : h === 1 ? 'Last hour' : 'Last ' + h + ' hours'}</option>)}
        </select>
      </div>
      {!!posts?.length && !filteredPosts?.length && <p>No posts match these filters.</p>}
      <p className="muted">Public LinkedIn and Telegram posts mentioning founders, engineering managers or recruiters. Check the original post before applying.</p>
      {!posts && !failed && <p>Loading posts...</p>}
      {posts?.length === 0 && <p>No indexed hiring posts in the past 30 days.</p>}
      <div className="stitch-leads-grid">{filteredPosts?.map(post =>
        <article className="panel hiring-post" key={post.url}>
          <small>{post.url.startsWith('https://t.me/') ? 'Telegram' : 'LinkedIn'} / Unverified / Found {new Date(post.firstSeenAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</small>
          <h3>{post.title}</h3><p>{post.description}</p>
          <div className="actions">
            <a className="button" href={post.url} target="_blank" rel="noreferrer"><ExternalLink/>Original</a>
            <button disabled={!!saving || saved.includes(post.url)} onClick={() => capture(post)}>
              <Plus/>{saved.includes(post.url) ? 'Saved' : saving === post.url ? 'Saving...' : 'Save lead'}
            </button>
          </div>
        </article>)}</div>
    </>}
  </section>
}
