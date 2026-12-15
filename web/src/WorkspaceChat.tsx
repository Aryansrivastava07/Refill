import { useEffect, useState } from 'react'
import { request } from './lib/api'

type Message = { prompt: string; reply: string; createdAt: string }
type State = { messages: Message[]; enabled: boolean; linked: boolean }
export function WorkspaceChat() {
  const [state, setState] = useState<State>({ messages: [], enabled: false, linked: false })
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState('')
  const refresh = () =>
    request<State>('workspace/chat')
      .then(setState)
      .catch((e) => setError(e.message))
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  async function ask(text: string) {
    setBusy(true)
    setError('')
    try {
      await request('workspace/chat', 'POST', { prompt: text })
      setPrompt('')
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel modal-form">
      {state.messages.map((m) => (
        <article key={m.createdAt}>
          <strong>{m.prompt}</strong>
          <p style={{ whiteSpace: 'pre-line' }}>
            {m.reply.split(/(https?:\/\/\S+)/).map((part, i) =>
              part.startsWith('http') ? (
                <a key={i} href={part}>
                  Open workspace
                </a>
              ) : (
                part
              ),
            )}
          </p>
        </article>
      ))}
      <div className="actions">
        {['My jobs', 'Picked jobs', 'Referrals', 'Application history'].map((q) => (
          <button key={q} disabled={busy} onClick={() => ask(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          void ask(prompt)
        }}
      >
        <label>
          Jobs and preferences
          <input
            placeholder="Set roles to frontend engineer, designer"
            required
            maxLength={500}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <button disabled={busy}>Send</button>
      </form>
      {state.enabled && (
        <button
          onClick={async () => {
            try {
              if (state.linked) {
                await request('workspace/chat/link', 'DELETE')
                setLink('')
                await refresh()
              } else {
                setLink((await request<{ url: string }>('workspace/chat/link', 'POST')).url)
              }
            } catch (e) {
              setError((e as Error).message)
            }
          }}
        >
          {state.linked ? 'Disconnect WhatsApp' : 'Link WhatsApp'}
        </button>
      )}
      {link && !state.linked && (
        <a href={link} target="_blank" rel="noreferrer">
          Open WhatsApp and send the linking code
        </a>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
