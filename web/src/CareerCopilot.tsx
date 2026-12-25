import { useState } from 'react'
import { Clipboard, Loader2, Sparkles } from 'lucide-react'
import { request } from './lib/api'
import { CvBuilder } from './CvBuilder'
import { showToast } from './Toast'
import './copilot.css'

type Advice = {
  assessment: string, resume: string[], practice: string, letter: string, questions: string[], followup: string
}
type Review = {
  verdict: string, score: number | null, matched: string[], gaps: string[], reason: string,
  canGenerate: boolean, canUseGroq: boolean, advice: Advice
}
type Research = { text: string, sources: { uri: string, title: string }[] }
type Job = { id: string, company: string, role: string, applyUrl: string, location: string, summary?: string | null, sharedContent?: string | null }
const sections = ['Fit', 'Application', 'Interview', 'Company'] as const

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); showToast('Copied to clipboard.', 'success') }
  catch { showToast('Clipboard unavailable. Select the text and copy it manually.', 'error') }
}

export function CareerCopilot({ job }: { job: Job }) {
  const [report, setReport] = useState<Review>()
  const [draft, setDraft] = useState<Advice>()
  const [provider, setProvider] = useState('')
  const [research, setResearch] = useState<Research>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [section, select] = useState<typeof sections[number]>('Fit')
  const advice = draft || report?.advice
  const closed = report?.verdict === 'Closed'
  const applied = report?.verdict === 'Already applied'
  async function run(action: 'review' | 'draft' | 'groq' | 'research') {
    setBusy(action)
    setError('')
    const path = 'workspace/career/copilot/' + encodeURIComponent(job.id)
    try {
      if (action === 'review') setReport(await request<Review>(path, 'POST', { action }))
      if (action === 'draft' || action === 'groq') {
        setDraft(await request<Advice>(path, 'POST', { action }))
        setProvider(action === 'draft' ? 'Gemini' : 'Groq')
      }
      if (action === 'research') setResearch(await request<Research>(path, 'POST', { action }))
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }
  return <section className="career-copilot" aria-label="Career Copilot">
    <div className="spread">
      <strong><Sparkles size={17}/> Career Copilot</strong>
      {!report ? <button type="button" disabled={!!busy} onClick={() => run('review')}>Review fit</button>
        : <strong>{report.verdict}{report.score !== null && ' · ' + report.score + '%'}</strong>}
    </div>
    {!report && !busy && <p>Compare your profile with this role and prepare your application.</p>}
    {report && advice && <>
      <div className="copilot-sections">{sections.map(s =>
        <button key={s} type="button" aria-pressed={s === section} onClick={() => select(s)}>{s}</button>)}</div>
      {section === 'Fit' && <>
        <p>{advice.assessment}</p>
        {draft && <details><summary>How Refill scored this job</summary><p>{report.reason}</p></details>}
        {report.matched.length > 0 && <p><b>On your profile</b> · {report.matched.join(', ')}</p>}
        {report.gaps.length > 0 && <p><b>Check against your resume</b> · {report.gaps.join(', ')}</p>}
        <h4>Practice task</h4><p>{advice.practice}</p>
      </>}
      {section === 'Application' && <>
        <h4>Resume edits</h4>
        <ul>{advice.resume.map((tip,i) => <li key={i}>{tip}</li>)}</ul>
        {!closed && !applied && <CvBuilder jobId={job.id} company={job.company} role={job.role} hasKey={report.canGenerate}/>}
        {!closed && <><h4>{applied ? 'Follow-up' : 'Cover letter'}</h4>
          <p>{applied ? advice.followup : advice.letter}</p>
          <button type="button" onClick={() => copy(applied ? advice.followup : advice.letter)}><Clipboard size={14}/>Copy draft</button></>}
      </>}
      {section === 'Interview' && <>
        <h4>Practice questions</h4>
        <ol>{advice.questions.map((q,i) => <li key={i}>{q}</li>)}</ol>
        <p>For each answer, describe the situation, your decision and a result you can verify.</p>
      </>}
      {section === 'Company' && (research ? <>
        <p>{research.text}</p>
        <h4>Sources</h4>
        {research.sources.map((s,i) => <a className="textlink" key={i} href={s.uri} target="_blank" rel="noreferrer">{s.title || new URL(s.uri).hostname} ↗</a>)}
      </> : <>
        <p>Check the employer's own pages for team priorities, recent work and interview expectations.</p>
        <a className="textlink" href={'https://www.google.com/search?q=' + encodeURIComponent(job.company + ' careers ' + job.role)} target="_blank" rel="noreferrer">Search for {job.company} careers ↗</a>
        {report.canGenerate && <>
          <p>Gemini and Google Search receive only the company and role for this research.</p>
          <button type="button" disabled={!!busy} onClick={() => run('research')}>Research company</button>
        </>}
      </>)}
      <div className="copilot-tools">
        {!report.canGenerate && <p>Connect Gemini in Integrations for tailored CVs and company research.</p>}
        {section !== 'Company' && (report.canGenerate || report.canUseGroq) && (draft ? <p>{provider} draft · Verify claims before sending.</p> : <>
            <p>Share the listing, fit assessment, skills, experience and projects with your chosen AI provider to personalize the drafts.</p>
            {report.canGenerate && <button type="button" className="primary" disabled={!!busy} onClick={() => run('draft')}><Sparkles size={15}/>Analyze with AI · Gemini</button>}
            {report.canUseGroq && <button type="button" disabled={!!busy} onClick={() => run('groq')}>Analyze with Groq</button>}
          </>)}
        <details><summary>Use with CareerOps</summary>
          <p>Paste this listing into your local CareerOps session for a second evaluation. Check the listing for private details before sharing.</p>
          <button type="button" onClick={() => copy([job.role, job.company, job.location, job.applyUrl, job.sharedContent || job.summary].filter(Boolean).join('\n'))}>Copy job for CareerOps</button>
        </details>
      </div>
    </>}
    {busy && <p role="status"><Loader2 size={14} className="spin"/> {busy === 'review' ? 'Checking fit…' : busy === 'research' ? 'Finding sources…' : 'Preparing drafts…'}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
