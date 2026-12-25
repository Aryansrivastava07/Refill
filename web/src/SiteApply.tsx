import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ExternalLink, Loader2, Pencil, Sparkles, Trash2, Upload } from 'lucide-react'
import { showToast } from './Toast'
import { request } from './lib/api'
import { Dialog } from './Dialog'
import type { Lead } from './LiveLeads'

type Resume = { slot: number; name: string; matched?: string[]; filenameOnly?: boolean }
type Field = {
  name: string
  label: string
  type: string
  required: boolean
  options: { label: string; value: string }[]
}
type TokenResult = { access_token?: string; error?: string }
type GoogleWindow = Window & {
  google?: {
    accounts: {
      oauth2: {
        initTokenClient: (config: {
          client_id: string
          scope: string
          callback: (value: TokenResult) => void
          prompt: string
          error_callback: (error: {type?:string}) => void
        }) => { requestAccessToken: () => void }
      }
    }
  }
}
const googleWindow = window as GoogleWindow
let loadingGoogle: Promise<void> | undefined
export function loadGoogle() {
  if (googleWindow.google?.accounts.oauth2) return Promise.resolve()
  return (loadingGoogle ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    const timer = window.setTimeout(() => {
      loadingGoogle = undefined
      script.remove()
      reject(Error('Google sign-in timed out. Check whether your browser blocks accounts.google.com, then reopen this application.'))
    }, 15000)
    script.onload = () => { window.clearTimeout(timer); resolve() }
    script.onerror = () => {
      window.clearTimeout(timer)
      loadingGoogle = undefined
      script.remove()
      reject(Error('Google sign-in could not load.'))
    }
    document.head.append(script)
  }))
}
function gmailToken() {
  return new Promise<string>((resolve, reject) => {
    const oauth = googleWindow.google?.accounts.oauth2
    if (!oauth || !import.meta.env.VITE_GOOGLE_CLIENT_ID)
      throw Error('Set VITE_GOOGLE_CLIENT_ID and enable Gmail API to send from this site.')
    oauth
      .initTokenClient({
        client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID,
        scope: 'https://www.googleapis.com/auth/gmail.send',
        prompt: 'select_account',
        callback: (r) =>
          r.access_token ? resolve(r.access_token) : reject(Error('Google did not authorize sending (' + (r.error || 'unknown error') + '). Check the selected account and OAuth project settings.')),
        error_callback: (e) => reject(Error(e.type === 'popup_failed_to_open' ? 'Your browser blocked the Google popup. Allow popups for Refill, then try again.' : 'Google authorization did not finish. Close the account window and try again.')),
      })
      .requestAccessToken()
  })
}

export function ResumeLibrary({ onSelect, disabled = false, jobId }: { jobId?: string; onSelect?: (slot: number, hasFile: boolean) => void, disabled?: boolean }) {
  const [files, setFiles] = useState<Resume[]>([])
  const [slot, setSlot] = useState(1)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const [suggestion, setSuggestion] = useState<Resume>()
  async function refresh(activeSlot?: number) {
    const next = await request<Resume[]>('workspace/resumes' + (jobId && !activeSlot ? '?job=' + encodeURIComponent(jobId) : ''))
    if (jobId && !activeSlot) setSuggestion(next[0])
    else setSuggestion(undefined)
    activeSlot ??= jobId ? next[0]?.slot ?? 1 : 1
    setSlot(activeSlot)
    setFiles(next)
    onSelectRef.current?.(activeSlot, next.some((r) => r.slot === activeSlot))
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message)).finally(() => setBusy(false))
  }, [])
  async function upload(file?: File) {
    if (!file) return
    setBusy(true)
    onSelect?.(slot, false)
    setError('')
    try {
      if (file.size > 4194304) throw Error('Choose a PDF up to 4 MB.')
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(Error('The PDF could not be read.'))
        reader.readAsDataURL(file)
      })
      await request('workspace/resumes/' + slot, 'PUT', { name: file.name, base64 })
      await refresh(slot)
    } catch (e) {
      onSelect?.(slot, hasSelected)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  const hasSelected = files.some((r) => r.slot === slot)
  return (
    <section className="stitch-subcard" aria-label="Application resumes">
      {jobId && busy && <small>Comparing saved resumes...</small>}
      {suggestion && <small className="muted">{suggestion.matched?.length
        ? 'Suggested ' + suggestion.name + ' based on ' + (suggestion.filenameOnly ? 'filename' : 'PDF content') + ' / ' + suggestion.matched.join(', ')
        : 'No keyword match. Check the selected resume before sending.'}</small>}
      <fieldset className="stitch-resume-row" disabled={disabled || busy}>
        <label className="stitch-resume-select-wrap">
          <span className="stitch-subcard-label">Application resume</span>
          <select
            value={slot}
            onChange={(e) => {
              const n = Number(e.target.value)
              setError('')
              setSlot(n)
              onSelect?.(n, files.some((r) => r.slot === n))
            }}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'Default' : 'Resume ' + n} · {files.find((r) => r.slot === n)?.name || 'Empty'}
              </option>
            ))}
          </select>
        </label>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf"
          hidden
          onChange={(e) => {
            void upload(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <div className="stitch-resume-actions">
          <button
            type="button"
            className="stitch-icon-btn"
            title={hasSelected ? 'Replace selected PDF' : 'Upload PDF'}
            aria-label={hasSelected ? 'Replace selected PDF' : 'Upload PDF'}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} />
          </button>
          {hasSelected && (
            <>
              <button
                type="button"
                className="stitch-icon-btn"
                title="Rename resume"
                aria-label="Rename resume"
                onClick={async () => {
                  const name = window.prompt('Resume name', files.find((r) => r.slot === slot)?.name)?.trim()
                  if (!name) return
                  setBusy(true)
                  setError('')
                  try {
                    await request('workspace/resumes/' + slot, 'PATCH', { name })
                    await refresh(slot)
                  } catch (e) {
                    setError((e as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                className="stitch-icon-btn danger"
                title="Remove selected resume"
                aria-label="Remove selected resume"
                onClick={async () => {
                  setBusy(true)
                  setError('')
                  onSelect?.(slot, false)
                  try {
                    await request('workspace/resumes/' + slot, 'DELETE')
                    await refresh(slot)
                  } catch (e) {
                    onSelect?.(slot, hasSelected)
                    setError((e as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            </>
          )}
        </div>
      </fieldset>
      {busy && <p className="stitch-inline-status" role="status">Updating resume…</p>}
      {error && <p role="alert" className="site-apply-alert">{error}</p>}
    </section>
  )
}

function isGenericDraft(subject: string, body: string) {
  return (
    !subject.trim() ||
    !body.trim() ||
    /^Interest in the .+ role$/i.test(subject.trim()) ||
    /Could we discuss the role and the experience you are looking for\?/i.test(body)
  )
}

export function SiteApply({
  lead,
  close,
  done,
  markApplied,
  saveDraft,
}: {
  lead: Lead
  close: () => void
  done: () => void
  markApplied?: () => void
  saveDraft: (subject: string, message: string) => void
}) {
  const job = lead.jobLead
  const email = job.recruiterEmail
  const board = /^https:\/\/(?:jobs(?:\.eu)?\.lever\.co|(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io)\//i.test(
    job.applyUrl,
  )
  const [channel, setChannel] = useState<'gmail' | 'board'>(email ? 'gmail' : 'board')
  const [slot, setSlot] = useState(1)
  const [slotHasResume, setSlotHasResume] = useState<boolean | undefined>(undefined)
  const [subject, setSubject] = useState(lead.coldEmailSubject || 'Application for ' + job.role)
  const [message, setMessage] = useState(
    lead.coldEmailBody ||
      'Hello ' +
        job.company +
        ' team,\n\nI would like to apply for the ' +
        job.role +
        ' position. I have attached my resume.',
  )
  const [drafting, setDrafting] = useState(false)
  const [draftModel, setDraftModel] = useState('')
  const [draftError, setDraftError] = useState('')
  const autoDrafted = useRef(false)
  const saveDraftRef = useRef(saveDraft)
  saveDraftRef.current = saveDraft
  const [fields, setFields] = useState<Field[]>([])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [prepState, setPrepState] = useState<'checking' | 'ready' | 'fallback'>(() =>
    email || board ? 'checking' : 'fallback',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = 'workspace/leads/' + job.id

  async function generateAiMail(automatic = false) {
    setDrafting(true)
    setDraftError('')
    try {
      const res = await request<{
        coldEmailSubject: string
        coldEmailBody: string
        provider?: string
        modelUsed?: string
      }>(path + '/draft-ai', 'POST', { kind: 'email', automatic, subject, body: message })
      setSubject(res.coldEmailSubject)
      setMessage(res.coldEmailBody)
      setDraftModel(res.provider === 'profile' ? 'Profile draft' : res.modelUsed || res.provider || 'AI')
      saveDraftRef.current(res.coldEmailSubject, res.coldEmailBody)
    } catch (e) {
      setDraftError((e as Error).message)
    } finally {
      setDrafting(false)
    }
  }

  useEffect(() => {
    if (channel !== 'gmail' || !email || autoDrafted.current) return
    if (!isGenericDraft(lead.coldEmailSubject || '', lead.coldEmailBody || '')) return
    autoDrafted.current = true
    void generateAiMail(true)
  }, [channel, email, path])
  useEffect(() => {
    let current = true
    setError('')
    if (!email && !board) {
      setPrepState('fallback')
      return
    }
    if (channel === 'board' && !board) {
      setPrepState('fallback')
      return
    }
    setPrepState('checking')
    async function prepare() {
      if (channel === 'gmail') {
        if (!import.meta.env.VITE_GOOGLE_CLIENT_ID)
          throw Error('Gmail sending needs a Google web client ID configured on this site.')
        await loadGoogle()
      } else if (board) {
        const result = await request<{ fields: Field[]; defaults: Record<string, string> }>(
          path + '/form',
          'POST',
        )
        if (current) {
          setFields(result.fields)
          setAnswers(result.defaults)
        }
      }
      if (current) setPrepState('ready')
    }
    void prepare().catch((e) => {
      if (current) {
        setError((e as Error).message)
        setPrepState('fallback')
      }
    })
    return () => {
      current = false
    }
  }, [channel, path, board, email])
  async function send(e: FormEvent) {
    e.preventDefault()
    if (prepState !== 'ready' || busy) return
    if (!slotHasResume) {
      setError('Upload or select a saved PDF resume in Application resumes first.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const payload =
        channel === 'gmail'
          ? { slot, channel, subject, message, token: await gmailToken() }
          : { slot, channel, answers }
      await request(path + '/submit', 'POST', payload)
      done()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function markAppliedOnSite() {
    setBusy(true)
    setError('')
    try {
      await request(path, 'PATCH', { status: 'APPLIED' })
      if (markApplied) markApplied()
      else done()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const externalUrl = job.applyUrl || job.sourceUrl || ''
  const isGmail = channel === 'gmail' && Boolean(email)
  const isBoard = channel === 'board' && board
  const showInlineForm = isGmail || (isBoard && prepState === 'ready')
  const gmailReady = isGmail && prepState === 'ready'
  const gmailDraftHref = 'https://mail.google.com/mail/?' + new URLSearchParams({ view: 'cm', to: email || '', su: subject, body: message })
  return (
    <Dialog
      title={'Apply for ' + job.role}
      subtitle={job.company + (job.location ? ' · ' + job.location : '')}
      close={close}
      busy={busy}
    >
      {email && board && (
        <label className="modal-channel-picker">
          <span>Apply through</span>
          <select disabled={busy} value={channel} onChange={(e) => setChannel(e.target.value as 'gmail' | 'board')}>
            <option value="gmail">Recruiter email</option>
            <option value="board">Employer form</option>
          </select>
        </label>
      )}
      {(email || board) && prepState === 'checking' && (
        <div className="loader-banner" role="status">
          <Loader2 size={16} className="spin" />
          <span>
            {channel === 'gmail'
              ? 'Loading Google authorization…'
              : 'Checking whether inline employer form is available…'}
          </span>
        </div>
      )}
      {isGmail && prepState === 'fallback' && error && (
        <div className="site-apply-alert" role="alert">
          <strong>Direct Gmail send unavailable</strong>
          <p>{error} You can still generate your AI email below and click Open draft in Gmail.</p>
        </div>
      )}
      {showInlineForm && (
        <>
          <ResumeLibrary jobId={job.id} disabled={busy} onSelect={(s, hasFile) => { setSlot(s); setSlotHasResume(hasFile) }} />
          <form className="modal-form" onSubmit={send}>
            {channel === 'gmail' ? (
              <>
                <div className="stitch-mail-bar">
                  <div className="stitch-mail-to">
                    <span className="stitch-to-chip">To: {email}</span>
                    {draftModel && <span className="stitch-model-chip">{draftModel}</span>}
                  </div>
                  <button type="button" className="stitch-ai-btn" disabled={busy || drafting} onClick={() => void generateAiMail()}>
                    {drafting ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                    {drafting ? 'Writing…' : 'Rewrite with AI'}
                  </button>
                </div>
                {draftError && <p className="site-apply-alert" role="alert">{draftError}</p>}
                <label>
                  <span>Subject</span>
                  <input
                    required
                    maxLength={180}
                    disabled={drafting}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </label>
                <label>
                  <span>Application email</span>
                  <textarea
                    required
                    rows={8}
                    maxLength={16000}
                    disabled={drafting}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>
              </>
            ) : (
              fields
                .filter((f) => f.type !== 'file')
                .map((f) => (
                  <label key={f.name}>
                    <span>{f.label}{f.required && !f.label.includes('*') ? ' *' : ''}</span>
                    {f.options.length ? (
                      <select
                        required={f.required}
                        value={answers[f.name] || ''}
                        onChange={(e) => setAnswers({ ...answers, [f.name]: e.target.value })}
                      >
                        <option value="">Choose an answer</option>
                        {f.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <textarea
                        required={f.required}
                        rows={f.type === 'textarea' ? 3 : 1}
                        value={answers[f.name] || ''}
                        onChange={(e) => setAnswers({ ...answers, [f.name]: e.target.value })}
                      />
                    )}
                  </label>
                ))
            )}
            {slotHasResume === false && (
              <p className="site-apply-alert" role="status">
                Upload a PDF resume in Application resumes above before submitting.
              </p>
            )}
            <div className="stitch-modal-footer">
              {channel === 'gmail' && (
                <button
                  type="button"
                  disabled={busy || drafting || !subject.trim() || !message.trim()}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      await request(path + '/draft', 'PUT', {
                        coldEmailSubject: subject,
                        coldEmailBody: message,
                      })
                      saveDraft(subject, message)
                      close()
                    } catch (e) {
                      setError((e as Error).message)
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Save draft
                </button>
              )}
              {(!isGmail || gmailReady) && (
                <button type="submit" className="primary" disabled={busy || drafting || !slotHasResume}>
                  {busy
                    ? 'Submitting…'
                    : channel === 'gmail'
                      ? 'Authorize Gmail & Send'
                      : 'Submit employer form'}
                </button>
              )}
            </div>
          </form>
          {channel === 'gmail' && (
            <div className="stitch-subcard site-apply-secondary">
              <div className="actions compact">
                <a className={'button' + (gmailReady ? '' : ' primary')} href={gmailDraftHref} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open draft in Gmail</a>
                {!gmailReady && (
                  <button type="button" disabled={busy} onClick={() => void markAppliedOnSite()}>
                    {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}Mark as applied
                  </button>
                )}
              </div>
              <small>Attach your PDF and send from Gmail. You can mark the job applied afterward.</small>
            </div>
          )}
        </>
      )}
      {!isGmail && prepState === 'fallback' && (
        <div className="stitch-subcard site-apply-fallback">
          {error ? (
            <div className="site-apply-alert" role="alert">
              <strong>Direct form submission is not supported for this employer</strong>
              <p>{error} Apply directly on {job.company}&apos;s page below, then mark it applied here.</p>
            </div>
          ) : (
            <p className="stitch-muted-copy">
              {job.company} accepts applications on its own site. Open the employer page to submit, then mark it applied here.
            </p>
          )}
          <div className="stitch-modal-footer">
            <button type="button" disabled={busy} onClick={() => void markAppliedOnSite()}>
              {busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}Mark as applied
            </button>
            {externalUrl ? (
              <a className="button primary" href={externalUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={14} />Open Employer Page
              </a>
            ) : null}
          </div>
        </div>
      )}
      {showInlineForm && !(isGmail && prepState === 'fallback') && error && <p className="site-apply-alert" role="alert">{error}</p>}
      {(showInlineForm || prepState === 'checking') && externalUrl && (
        <a className="button" href={externalUrl} target="_blank" rel="noreferrer">
          <ExternalLink />Open employer or source page
        </a>
      )}
    </Dialog>
  )
}

export function BatchApplications({ leads, sent }: { leads: Lead[]; sent: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [slot, setSlot] = useState(1)
  const [hasResume, setHasResume] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const cancel = useRef(false)
  const drafts = leads
    .filter(
      (l) =>
        l.status === 'PICKED' &&
        !l.emailDispatch &&
        l.jobLead.recruiterEmail &&
        l.coldEmailBody &&
        l.coldEmailSubject,
    )
    .slice(0, 10)
  useEffect(
    () => () => {
      cancel.current = true
    },
    [],
  )
  async function sendAll() {
    const batch = [...drafts]
    setPending(true)
    cancel.current = false
    try {
      const token = await gmailToken()
      for (let sec = 5; sec > 0; sec--) {
        if (cancel.current) return
        setMessage('Sending in ' + sec + ' seconds…')
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      for (const lead of batch) {
        if (cancel.current) return
        setMessage('Sending to ' + lead.jobLead.company + '…')
        await request('workspace/leads/' + lead.jobLead.id + '/submit', 'POST', {
          channel: 'gmail',
          slot,
          token,
          subject: lead.coldEmailSubject,
          message: lead.coldEmailBody,
        })
        sent(lead.jobLead.id)
      }
      setOpen(false)
    } catch (e) {
      setMessage((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  if (!open)
    return drafts.length > 1 && import.meta.env.VITE_GOOGLE_CLIENT_ID ? (
      <button
        onClick={() => {
          setMessage('')
          setHasResume(false)
          setOpen(true)
          void loadGoogle().catch((e) => setMessage(e.message))
        }}
      >
        Review batch of {drafts.length} emails
      </button>
    ) : null
  return (
    <Dialog title="Review application emails" close={() => setOpen(false)} busy={pending}>
      <ResumeLibrary disabled={pending} onSelect={(s, hasFile) => { setSlot(s); setHasResume(hasFile) }} />
      {drafts.map((l) => (
        <details key={l.jobLead.id}>
          <summary>
            {l.jobLead.role} · {l.jobLead.recruiterEmail}
          </summary>
          <strong>{l.coldEmailSubject}</strong>
          <p>{l.coldEmailBody}</p>
        </details>
      ))}
      {message && <p role="status">{message}</p>}
      {pending ? (
        <button
          onClick={() => {
            cancel.current = true
            setMessage('Remaining emails cancelled.')
          }}
        >
          Cancel remaining emails
        </button>
      ) : (
        <button disabled={!drafts.length || !hasResume} onClick={sendAll}>
          Authorize Gmail and send {drafts.length} emails
        </button>
      )}
    </Dialog>
  )
}

export function ReferralEmail({ lead }: { lead: Lead }) {
  const [editing, setEditing] = useState(false)
  const [hasResume, setHasResume] = useState(false)
  const [recipient, setRecipient] = useState('')
  const [message, setMessage] = useState(
    lead.referralDmBody ||
      'Hello, I am interested in the ' +
        lead.jobLead.role +
        ' opening. Would you consider referring me? My resume is attached.',
  )
  const [slot, setSlot] = useState(1)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  if (!editing)
    return (
      <button
        onClick={() => {
          if (lead.referralDmBody) setMessage(lead.referralDmBody)
          setEditing(true)
          if (import.meta.env.VITE_GOOGLE_CLIENT_ID) void loadGoogle().catch((e) => setStatus(e.message))
        }}
      >
        Request a referral by email
      </button>
    )
  return (
    <section className="panel">
      <h3>Request a referral</h3>
      <ResumeLibrary disabled={busy} onSelect={(s, hasFile) => { setSlot(s); setHasResume(hasFile) }} />
      <form
        className="modal-form"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!import.meta.env.VITE_GOOGLE_CLIENT_ID) {
            const draft = new URLSearchParams({ view: 'cm', to: recipient, su: 'Referral request for ' + lead.jobLead.role, body: message })
            window.open('https://mail.google.com/mail/?' + draft, '_blank', 'noopener,noreferrer')
            return
          }
          setBusy(true)
          setStatus('')
          try {
            await request('workspace/leads/' + lead.jobLead.id + '/referral', 'POST', {
              slot,
              recipient,
              message,
              token: await gmailToken(),
            })
            setStatus('Request sent. Track it in Referrals.')
          } catch (err) {
            setStatus((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          Employee’s work email
          <input type="email" required value={recipient} onChange={(e) => setRecipient(e.target.value)} />
        </label>
        <label>
          Your note
          <textarea required rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        {import.meta.env.VITE_GOOGLE_CLIENT_ID
          ? <button disabled={busy || !hasResume}>Authorize Gmail and send referral request</button>
          : <><button>Open draft in Gmail</button><small>Attach your PDF and send from Gmail. Only direct sends appear in Referrals.</small></>}
      </form>
      {status && <p role="status">{status}</p>}
    </section>
  )
}

export function ReferralHistory() {
  const [rows, setRows] = useState<
    { id: string; company: string; role: string; recipient: string; message: string; status: string }[]
  >([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    void request<typeof rows>('workspace/referral-history')
      .then(setRows)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  return (
    <section className="panel">
      {loading
        ? 'Loading referrals…'
        : error ||
          (!rows.length
            ? 'Open a job’s details to find employees and request a referral.'
            : rows.map((r) => (
                <details key={r.id}>
                  <summary>
                    {r.role} · {r.company} · {r.status}
                  </summary>
                  <p>{r.recipient}</p>
                  {r.status !== 'pending' && <label>Referral outcome
                    <select value={r.status} onChange={async e => {
                      const status = e.target.value
                      try {
                        await request('workspace/career/referrals/' + r.id,'PATCH',{status})
                        setRows(old => old.map(row => row.id === r.id ? { ...row, status } : row))
                      } catch (err) { showToast((err as Error).message,'error') }
                    }}>
                      {['sent', 'replied', 'referred', 'declined'].map(s => <option key={s}>{s}</option>)}
                    </select>
                  </label>}
                  <p>{r.message}</p>
                </details>
              )))}
    </section>
  )
}
