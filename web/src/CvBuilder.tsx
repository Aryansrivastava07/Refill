import { useState } from 'react'
import { Check, Clipboard, Code2, Download, Eye, FileText, Loader2, Pencil, Printer, RefreshCw, Sparkles } from 'lucide-react'
import { appendCvNodes, buildLatex, cvLayouts, parsePlainCv, printLayoutCss, sanitizeStructuredCv, type CvLayout, type StructuredCv } from './cvTemplates'
import { Dialog } from './Dialog'
import { request } from './lib/api'
import { showToast } from './Toast'

type Changelog = {
  added: string[]
  modified: string[]
  omitted: string[]
}

type VerificationViolation = {
  field: string
  claimed: string
  reason: string
  severity: 'ERROR' | 'WARN'
}

type AtsCheckItem = {
  id: string
  status: 'PASS' | 'WARN' | 'FAIL'
  message: string
}

type Draft = {
  cv: string
  assessment: string
  suggestions: string[]
  changelog?: Changelog
  structured?: StructuredCv
  verification?: { passed: boolean; violations: VerificationViolation[] }
  atsReport?: {
    score: number
    checks: AtsCheckItem[]
    matchedKeywords: string[]
    missingKeywords: string[]
  }
}

type ViewTab = 'preview' | 'edit' | 'latex'

function CvSheetPreview({ cv, layout }: { cv: StructuredCv, layout: CvLayout }) {
  return <div className={'cv-paper-frame'}>
    <article className={'cv-sheet layout-' + layout}>
      <header className="cv-header">
        {cv.fullName && <h1>{cv.fullName}</h1>}
        {cv.headline && <p className="cv-headline">{cv.headline}</p>}
        {!!cv.contactLine.length && <div className="cv-contact">{cv.contactLine.map((c, i) => <span key={i}>{c}</span>)}</div>}
      </header>
      {cv.summary && <section className="cv-section"><h2>Summary</h2><p className="cv-summary">{cv.summary}</p></section>}
      {!!cv.skillGroups.length && <section className="cv-section">
        <h2>Technical Skills</h2>
        <div className="cv-skills-list">
          {cv.skillGroups.map((g, i) => <p key={i} className="cv-skill-row"><strong>{g.label}: </strong>{g.skills.join(', ')}</p>)}
        </div>
      </section>}
      {cv.sections.map((section, idx) => section.items.length > 0 && <section key={idx} className="cv-section">
        <h2>{section.title}</h2>
        {section.items.map((item, j) => <div key={j} className="cv-entry">
          {(item.heading || item.dateOrMeta) && <div className="cv-entry-top">
            <strong>{item.heading || item.subheading}</strong>
            {item.dateOrMeta && <span className="cv-entry-date">{item.dateOrMeta}</span>}
          </div>}
          {((item.heading && item.subheading) || item.location) && <div className="cv-entry-sub">
            <span>{item.heading ? item.subheading : ''}</span>
            {item.location && <span>{item.location}</span>}
          </div>}
          {!!item.bullets.length && <ul className="cv-bullets">{item.bullets.map((b, k) => <li key={k}>{b}</li>)}</ul>}
        </div>)}
      </section>)}
    </article>
  </div>
}

export function CvBuilder({ jobId, role, company, hasKey, compact = false }: { jobId?: string, role?: string, company?: string, hasKey?: boolean, compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editedText, setEditedText] = useState(false)
  const [layout, setLayout] = useState<CvLayout>('classic')
  const [view, setView] = useState<ViewTab>('preview')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'' | 'cv' | 'tex'>('')
  const [error, setError] = useState('')
  const titleLabel = [role, company].filter(Boolean).join(' · ')

  async function generate() {
    setBusy(true); setError(''); setCopied('')
    try {
      const result = await request<Draft>('workspace/cv', 'POST', { jobId })
      setDraft(result)
      setEditedText(false)
      setView('preview')
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unable to build CV.'
      setError(msg)
      showToast(msg, 'error')
    } finally {
      setBusy(false)
    }
  }

  const resolvedCv: StructuredCv | null = draft
    ? sanitizeStructuredCv(!editedText && draft.structured?.fullName ? draft.structured : parsePlainCv(draft.cv, draft.structured))
    : null
  const latexCode = resolvedCv ? buildLatex(resolvedCv, layout) : ''

  async function copyText(kind: 'cv' | 'tex', text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setTimeout(() => setCopied(''), 2500)
    } catch {
      setError('Select the text and copy it manually.')
    }
  }

  function downloadFile(content: string, ext: 'txt' | 'tex', mime: string) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }))
    const link = document.createElement('a')
    link.href = url
    link.download = (role || 'Resume').replace(/[^\w\s-]+/g, '').trim() + ' CV.' + ext
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function print() {
    if (!resolvedCv) return
    const page = window.open('', '_blank')
    if (!page) { setError('Allow the print window or download the .tex / .txt version.'); return }
    page.opener = null
    page.document.title = (role || resolvedCv.fullName || 'Resume') + ' CV'
    const style = page.document.createElement('style')
    style.textContent = printLayoutCss
    page.document.head.append(style)
    page.document.body.replaceChildren()
    appendCvNodes(page.document.body, resolvedCv, layout)
    page.focus()
    setTimeout(() => page.print(), 100)
  }

  return <><button type="button" className={compact ? 'btn-compact' : undefined} onClick={() => setOpen(true)}><FileText/>{jobId ? (compact ? 'CV advice' : 'CV & resume advice') : 'Build CV'}</button>
    {open && <Dialog title={jobId ? 'CV & resume advice' : 'CV builder'} close={() => setOpen(false)} busy={busy}>
      <div className="cv-builder">
        {titleLabel && <p className="cv-role">{titleLabel}</p>}
        {hasKey === false ? <div className="cv-review">
          <p>Connect your personal Gemini key or configure <code>GEMINI_API_KEY</code> on the server to analyze your resume and generate a tailored CV.</p>
          <a className="button primary" href="#account/integrations" onClick={() => setOpen(false)}>Connect Gemini key</a>
        </div> : draft && resolvedCv ? <>
          <section className="cv-review" aria-label="Resume review and changelog">
            <div className="spread">
              <h3>Resume review</h3>
              <span className={'badge' + ((draft.suggestions.length || draft.changelog?.added.length || draft.changelog?.modified.length || draft.changelog?.omitted.length) ? ' badge-warn' : '')}>
                {draft.changelog && (draft.changelog.added.length || draft.changelog.modified.length || draft.changelog.omitted.length)
                  ? 'Tailored for role'
                  : draft.suggestions.length
                    ? 'Modifications suggested'
                    : 'Resume aligned'}
              </span>
            </div>
            <p>{draft.assessment}</p>
            {(draft.atsReport || draft.verification) && (
              <div className="cv-verify-bar" aria-label="Verification and ATS parseability checks">
                {draft.atsReport && (
                  <span className={'cv-tag ' + (draft.atsReport.score >= 80 ? 'cv-tag-pass' : draft.atsReport.score >= 60 ? 'cv-tag-warn' : 'cv-tag-fail')}>
                    ATS {draft.atsReport.score}/100
                  </span>
                )}
                {draft.verification && (
                  <span className={'cv-tag ' + (!draft.verification.passed ? 'cv-tag-fail' : draft.verification.violations.length ? 'cv-tag-warn' : 'cv-tag-pass')}>
                    {!draft.verification.passed
                      ? `${draft.verification.violations.filter(v => v.severity === 'ERROR').length} fact mismatch(es)`
                      : draft.verification.violations.length
                        ? `${draft.verification.violations.length} skill(s) to verify`
                        : 'Facts verified'}
                  </span>
                )}
                {draft.atsReport && draft.atsReport.matchedKeywords.length + draft.atsReport.missingKeywords.length > 0 && (
                  <span className="muted">
                    JD keywords: {draft.atsReport.matchedKeywords.length}/{draft.atsReport.matchedKeywords.length + draft.atsReport.missingKeywords.length}
                  </span>
                )}
              </div>
            )}
            {draft.verification && draft.verification.violations.length > 0 && (
              <ul className="cv-checks-list" aria-label="Verification notices">
                {draft.verification.violations.map((v, i) => (
                  <li key={i}>
                    <strong>{v.severity === 'ERROR' ? 'Check claim' : 'Verify skill'} ({v.field}):</strong> {v.claimed} — {v.reason}
                  </li>
                ))}
              </ul>
            )}
            {draft.atsReport && draft.atsReport.checks.some(c => c.status !== 'PASS') && (
              <ul className="cv-checks-list" aria-label="ATS check warnings">
                {draft.atsReport.checks.filter(c => c.status !== 'PASS').map(c => (
                  <li key={c.id}><strong>ATS {c.status}:</strong> {c.message}</li>
                ))}
              </ul>
            )}
            {draft.changelog && (draft.changelog.added.length > 0 || draft.changelog.modified.length > 0 || draft.changelog.omitted.length > 0) && (
              <div className="cv-changelog" aria-label="CV changelog">
                {draft.changelog.added.length > 0 && <div className="cv-changelog-group">
                  <span className="cv-tag cv-tag-add">Added</span>
                  <ul>{draft.changelog.added.map((item, i) => <li key={i}>{item}</li>)}</ul>
                </div>}
                {draft.changelog.modified.length > 0 && <div className="cv-changelog-group">
                  <span className="cv-tag cv-tag-mod">Updated</span>
                  <ul>{draft.changelog.modified.map((item, i) => <li key={i}>{item}</li>)}</ul>
                </div>}
                {draft.changelog.omitted.length > 0 && <div className="cv-changelog-group">
                  <span className="cv-tag cv-tag-omit">Omitted</span>
                  <ul>{draft.changelog.omitted.map((item, i) => <li key={i}>{item}</li>)}</ul>
                </div>}
              </div>
            )}
            {!!draft.suggestions.length && <>
              <p className="cv-subhead">Optional edits to review:</p>
              <ul className="cv-suggestions">{draft.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </>}
          </section>

          <div className="cv-toolbar">
            <div className="segments" role="tablist" aria-label="CV output view">
              <button type="button" role="tab" aria-selected={view === 'preview'} aria-pressed={view === 'preview'} onClick={() => setView('preview')}><Eye/>Preview</button>
              <button type="button" role="tab" aria-selected={view === 'edit'} aria-pressed={view === 'edit'} onClick={() => setView('edit')}><Pencil/>Edit text</button>
              <button type="button" role="tab" aria-selected={view === 'latex'} aria-pressed={view === 'latex'} onClick={() => setView('latex')}><Code2/>LaTeX (.tex)</button>
            </div>
            <label className="cv-layout-picker">Layout
              <select value={layout} onChange={e => setLayout(e.target.value as CvLayout)}>
                {cvLayouts.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </label>
          </div>

          {view === 'preview' && <CvSheetPreview cv={resolvedCv} layout={layout}/>}
          {view === 'edit' && <label className="cv-editor">Edit plain-text CV (updates PDF &amp; LaTeX automatically)
            <textarea value={draft.cv} onChange={e => { setEditedText(true); setDraft({ ...draft, cv: e.target.value }) }} rows={14}/>
          </label>}
          {view === 'latex' && <label className="cv-editor">LaTeX source ({cvLayouts.find(l => l.id === layout)?.label} — Overleaf / pdflatex ready)
            <textarea className="cv-latex-box" readOnly value={latexCode} rows={14} onFocus={e => e.target.select()}/>
          </label>}

          <div className="modal-footer-split">
            <div className="actions">
              <button type="button" disabled={busy} onClick={generate}>{busy ? <Loader2 className="spin"/> : <RefreshCw/>}{busy ? 'Refreshing…' : 'Regenerate'}</button>
              <button type="button" disabled={!latexCode} onClick={() => downloadFile(latexCode, 'tex', 'application/x-tex;charset=utf-8')}><Download/>Download .tex</button>
              <button type="button" disabled={!draft.cv.trim()} onClick={() => downloadFile(draft.cv, 'txt', 'text/plain;charset=utf-8')}><Download/>Download .txt</button>
            </div>
            <div className="actions">
              {view === 'latex'
                ? <button type="button" onClick={() => copyText('tex', latexCode)}>{copied === 'tex' ? <><Check/>Copied LaTeX</> : <><Clipboard/>Copy LaTeX</>}</button>
                : <button type="button" disabled={!draft.cv.trim()} onClick={() => copyText('cv', draft.cv)}>{copied === 'cv' ? <><Check/>Copied</> : <><Clipboard/>Copy text</>}</button>}
              <button type="button" className="primary" onClick={print}><Printer/>Print / Save PDF</button>
            </div>
          </div>
          {busy && <div className="loader-banner" role="status"><Loader2 size={16} className="spin"/><span>Regenerating tailored CV…</span></div>}
        </> : <div className="cv-intro">
          <p>Gemini compares your saved resume{jobId ? ' against this job description' : ''}, tells you if your resume needs changes, and drafts a formatted CV (Classic LaTeX, ACM Engineering, Modern) plus compilable <code>.tex</code> code.</p>
          <button type="button" className="primary" disabled={busy} onClick={generate}>{busy ? <Loader2 className="spin"/> : <Sparkles/>}{busy ? 'Generating…' : 'Review resume and build CV'}</button>
          {busy && <div className="loader-banner" role="status"><Loader2 size={16} className="spin"/><span>Analyzing resume and generating CV &amp; LaTeX…</span></div>}
        </div>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>}
  </>
}
