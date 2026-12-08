import { useState, type FormEvent } from 'react'
import { Bot, Clipboard, Loader2, Sparkles, X } from 'lucide-react'
import { request } from './lib/api'
import { showToast } from './Toast'

type BotAnswer = {
  answer: string
  selectedOption?: string
  confidence: 'HIGH' | 'MEDIUM' | 'NEEDS_INPUT'
  usedEvidence: string[]
  missingFacts: string[]
  modelUsed: string
  provider: string
  fallbackUsed: boolean
  primaryError?: string
}

export type BotLeadOption = {
  id: string
  role: string
  company: string
  summary?: string | null
}

export function ApplyBotWidget({
  jobs,
  hasProfile,
}: {
  jobs?: BotLeadOption[]
  hasProfile: boolean
}) {
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [tone, setTone] = useState<'concise' | 'star' | 'technical'>('concise')
  const [selectedJobId, setSelectedJobId] = useState('')
  const [maxLength, setMaxLength] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<BotAnswer | null>(null)
  const [draft, setDraft] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!hasProfile) {
      showToast('Upload your resume in Profile & Resume first.', 'info')
      return
    }
    const cleanQ = question.trim()
    if (cleanQ.length < 2) return
    setBusy(true)
    try {
      const job = jobs?.find(j => j.id === selectedJobId)
      const cap = Number(maxLength)
      const res = await request<BotAnswer>('workspace/answer-question', 'POST', {
        question: cleanQ,
        tone,
        maxLength: Number.isFinite(cap) && cap >= 10 ? cap : undefined,
        jobContext: job
          ? { jobLeadId: job.id, company: job.company, role: job.role, descriptionSnippet: job.summary || undefined }
          : undefined,
      })
      setResult(res)
      setDraft(res.answer)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not draft an answer.', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function copyDraft() {
    if (!draft) return
    try {
      await navigator.clipboard.writeText(draft)
      showToast('Answer copied.', 'success')
    } catch {
      showToast('Select and copy the drafted answer manually.', 'info')
    }
  }

  return (
    <div className="floating-bot-anchor" aria-live="polite">
      {open && (
        <section className="panel floating-bot-drawer" aria-label="Floating Application Assistant Bot">
          <div className="spread floating-bot-head">
            <div className="floating-bot-title">
              <Sparkles size={16}/>
              <strong>Apply Assistant Bot</strong>
            </div>
            <button type="button" className="icon btn-compact" aria-label="Minimize bot" onClick={() => setOpen(false)}>
              <X size={16}/>
            </button>
          </div>
          <p className="muted floating-bot-sub">
            Paste any job form question to draft an answer grounded in your resume (Gemini primary + lightweight fallback).
          </p>
          <form className="floating-bot-form" onSubmit={submit}>
            {jobs && jobs.length > 0 && (
              <label>Target role context (optional)
                <select value={selectedJobId} onChange={e => setSelectedJobId(e.target.value)}>
                  <option value="">General resume context</option>
                  {jobs.slice(0, 20).map(j => (
                    <option key={j.id} value={j.id}>{j.role} · {j.company}</option>
                  ))}
                </select>
              </label>
            )}
            <label>Form question
              <textarea
                rows={2}
                required
                minLength={2}
                maxLength={1000}
                value={question}
                onChange={e => setQuestion(e.target.value)}
                placeholder="e.g. Why do you want to join this team? Or paste any custom application prompt…"
              />
            </label>
            <div className="floating-bot-controls">
              <label>Tone
                <select value={tone} onChange={e => setTone(e.target.value as 'concise' | 'star' | 'technical')}>
                  <option value="concise">Concise</option>
                  <option value="star">Detailed / STAR</option>
                  <option value="technical">Technical</option>
                </select>
              </label>
              <label>Max chars
                <input type="number" min={10} max={5000} value={maxLength} onChange={e => setMaxLength(e.target.value)} placeholder="Optional"/>
              </label>
            </div>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? <Loader2 className="spin"/> : <Sparkles/>}
              {busy ? 'Drafting answer…' : 'Draft answer'}
            </button>
          </form>

          {result && (
            <div className="floating-bot-output">
              <div className="lead-badges">
                <span className={'badge' + (result.fallbackUsed ? ' badge-warn' : '')}>
                  {result.fallbackUsed ? `Fallback · ${result.modelUsed}` : result.modelUsed}
                </span>
                <span className="badge">{result.confidence}</span>
              </div>
              {result.missingFacts.length > 0 && (
                <p className="floating-bot-warn">
                  <strong>Confirm before submitting:</strong> {result.missingFacts.join(', ')}
                </p>
              )}
              <textarea rows={4} value={draft} onChange={e => setDraft(e.target.value)} aria-label="Drafted answer"/>
              <div className="actions">
                <button type="button" className="btn-compact" onClick={() => void copyDraft()}>
                  <Clipboard/>Copy answer
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      <button
        type="button"
        className="primary floating-bot-pill"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
      >
        <Bot size={18}/>
        <span>{open ? 'Hide Bot' : 'Apply Bot'}</span>
      </button>
    </div>
  )
}
