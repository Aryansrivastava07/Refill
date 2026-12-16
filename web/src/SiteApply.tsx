import { useEffect, useRef, useState, type FormEvent } from 'react'
import { request } from './lib/api'
import { Dialog } from './Dialog'
import type { Lead } from './LiveLeads'

type Resume = { slot: number; name: string }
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
          r.access_token ? resolve(r.access_token) : reject(Error('Google did not authorize sending (' + (r.error || 'unknown error') + '). Check the selected account and this OAuth project?s audience.')),
        error_callback: (e) => reject(Error(e.type === 'popup_failed_to_open' ? 'Your browser blocked the Google popup. Allow popups for Refill, then try again.' : 'Google authorization did not finish. Close the account window and try again.')),
      })
      .requestAccessToken()
  })
}

export function ResumeLibrary({ onSelect }: { onSelect?: (slot: number) => void }) {
  const [files, setFiles] = useState<Resume[]>([])
  const [slot, setSlot] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function refresh() {
    setFiles(await request<Resume[]>('workspace/resumes'))
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message))
  }, [])
  async function upload(file?: File) {
    if (!file) return
    setBusy(true)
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
      await refresh()
      onSelect?.(slot)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel modal-form">
      <h3>Application resumes</h3>
      <label>
        Resume to use
        <select
          disabled={busy}
          value={slot}
          onChange={(e) => {
            const n = Number(e.target.value)
            setSlot(n)
            onSelect?.(n)
          }}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? 'Default' : 'Resume ' + n} · {files.find((r) => r.slot === n)?.name || 'Empty'}
            </option>
          ))}
        </select>
      </label>
      <label>
        {files.some((r) => r.slot === slot) ? 'Replace selected PDF' : 'Upload PDF'}
        <input
          type="file"
          accept="application/pdf"
          disabled={busy}
          onChange={(e) => {
            void upload(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </label>
      {files.some((r) => r.slot === slot) && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await request('workspace/resumes/' + slot, 'DELETE')
              await refresh()
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          Remove selected resume
        </button>
      )}
      {files.some((r) => r.slot === slot) && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            const name = window.prompt('Resume name', files.find((r) => r.slot === slot)?.name)?.trim()
            if (!name) return
            setBusy(true)
            try {
              await request('workspace/resumes/' + slot, 'PATCH', { name })
              await refresh()
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          Rename resume
        </button>
      )}
      {busy && <p role="status">Updating resume…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

export function SiteApply({
  lead,
  close,
  done,
  saveDraft,
}: {
  lead: Lead
  close: () => void
  done: () => void
  saveDraft: (subject: string, message: string) => void
}) {
  const job = lead.jobLead
  const email = job.recruiterEmail
  const board = /^https:\/\/(?:jobs(?:\.eu)?\.lever\.co|(?:job-boards|boards)\.greenhouse\.io)\//i.test(
    job.applyUrl,
  )
  const [channel, setChannel] = useState(email ? 'gmail' : 'board')
  const [slot, setSlot] = useState(1)
  const [subject, setSubject] = useState(lead.coldEmailSubject || 'Application for ' + job.role)
  const [message, setMessage] = useState(
    lead.coldEmailBody ||
      'Hello ' +
        job.company +
        ' team,\n\nI would like to apply for the ' +
        job.role +
        ' position. I have attached my resume.',
  )
  const [fields, setFields] = useState<Field[]>([])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = 'workspace/leads/' + job.id
  useEffect(() => {
    let current = true
    setReady(false)
    setError('')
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
      } else return
      if (current) setReady(true)
    }
    void prepare().catch((e) => {
      if (current) setError(e.message)
    })
    return () => {
      current = false
    }
  }, [channel, path, board])
  async function send(e: FormEvent) {
    e.preventDefault()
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
  return (
    <Dialog title={'Apply for ' + job.role} close={close} busy={busy}>
      <p>
        {job.company} · {job.location}
      </p>
      {email && board && (
        <label>
          Apply through
          <select disabled={busy} value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="gmail">Recruiter email</option>
            <option value="board">Employer form</option>
          </select>
        </label>
      )}
      {(email || board) && (
        <>
          <ResumeLibrary onSelect={setSlot} />
          <form className="modal-form" onSubmit={send}>
            {channel === 'gmail' ? (
              <>
                <p>To {email}</p>
                <label>
                  Subject
                  <input
                    required
                    maxLength={180}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </label>
                <label>
                  Application email
                  <textarea
                    required
                    rows={7}
                    maxLength={16000}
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
                    {f.label}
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
            {channel === 'gmail' && (
              <button
                type="button"
                disabled={busy || !subject.trim() || !message.trim()}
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
                Save draft for later
              </button>
            )}
            {channel === 'gmail' && !ready && <p role="status">{error || 'Loading Google authorization?'}</p>}
            <button className="primary" disabled={busy || !ready}>
              {busy
                ? 'Submitting…'
                : channel === 'gmail'
                  ? 'Authorize Gmail and send application'
                  : 'Submit employer form'}
            </button>
          </form>
          {channel === 'gmail' && <div className="actions">
            <a className="button" href={'https://mail.google.com/mail/?' + new URLSearchParams({view:'cm',to:email || '',su:subject,body:message})}>Open draft in Gmail</a>
            <small>Attach your PDF and send from Gmail. You can mark the job applied afterward.</small>
          </div>}
        </>
      )}
      {!email && !board && (
        <p>
          This employer accepts applications on its own site. Your pick is saved so you can track it after
          submitting.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {(job.applyUrl || job.sourceUrl) && (
        <a className="button" href={job.applyUrl || job.sourceUrl!} target="_blank" rel="noreferrer">
          Open employer or source page
        </a>
      )}
    </Dialog>
  )
}

export function BatchApplications({ leads, sent }: { leads: Lead[]; sent: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [slot, setSlot] = useState(1)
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
    return drafts.length > 1 ? (
      <button
        onClick={() => {
          setMessage('')
          setOpen(true)
          void loadGoogle().catch((e) => setMessage(e.message))
        }}
      >
        Review batch of {drafts.length} emails
      </button>
    ) : null
  return (
    <Dialog title="Review application emails" close={() => setOpen(false)} busy={pending}>
      <ResumeLibrary onSelect={setSlot} />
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
        <button disabled={!drafts.length} onClick={sendAll}>
          Authorize Gmail and send {drafts.length} emails
        </button>
      )}
    </Dialog>
  )
}

export function ReferralEmail({ lead }: { lead: Lead }) {
  const [editing, setEditing] = useState(false)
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
          setEditing(true)
          void loadGoogle().catch((e) => setStatus(e.message))
        }}
      >
        Request a referral by email
      </button>
    )
  return (
    <section className="panel">
      <h3>Request a referral</h3>
      <ResumeLibrary onSelect={setSlot} />
      <form
        className="modal-form"
        onSubmit={async (e) => {
          e.preventDefault()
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
        <button disabled={busy}>Authorize Gmail and send referral request</button>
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
                  <p>{r.message}</p>
                </details>
              )))}
    </section>
  )
}
