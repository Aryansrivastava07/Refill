import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { Loader2, MessageSquare, Send, Smartphone } from 'lucide-react'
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
    if (!text.trim()) return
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
    <section className="panel chat-shell">
      <div className="spread chat-head">
        <div className="chat-title-row">
          <MessageSquare size={18} />
          <div>
            <h2>Workspace assistant</h2>
            <p className="muted">Ask for matches, picks, referrals, or update your target roles &amp; cities.</p>
          </div>
        </div>
        {state.enabled && (
          <button
            type="button"
            className="btn-compact"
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
            <Smartphone size={14} />
            {state.linked ? 'Disconnect WhatsApp' : 'Link WhatsApp'}
          </button>
        )}
      </div>

      {link && !state.linked && (
        <div className="site-apply-alert">
          <a className="textlink" href={link} target="_blank" rel="noreferrer">
            Open WhatsApp and send the linking code
          </a>
        </div>
      )}

      <div className="chat-thread" aria-live="polite">
        {state.messages.length === 0 ? (
          <p className="muted chat-empty">Try one of the quick commands below or type a preference update.</p>
        ) : (
          state.messages.map((m, idx) => (
            <motion.article
              key={m.createdAt + idx}
              className="chat-turn"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2 }}
            >
              <div className="chat-bubble chat-user">{m.prompt}</div>
              <div className="chat-bubble chat-bot">
                {m.reply.split(/(https?:\/\/\S+)/).map((part, i) =>
                  part.startsWith('http') ? (
                    <a key={i} className="textlink" href={part}>
                      Open workspace
                    </a>
                  ) : (
                    part
                  ),
                )}
              </div>
            </motion.article>
          ))
        )}
      </div>

      <div className="nl-examples">
        {['My jobs', 'Picked jobs', 'Referrals', 'Application history'].map((q) => (
          <button key={q} type="button" className="nl-chip" disabled={busy} onClick={() => void ask(q)}>
            {q}
          </button>
        ))}
      </div>

      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault()
          void ask(prompt)
        }}
      >
        <input
          aria-label="Jobs and preferences"
          placeholder="Ask anything or say: Set roles to frontend engineer, designer"
          required
          maxLength={500}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" className="primary btn-compact" disabled={busy || !prompt.trim()}>
          {busy ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
          <span>{busy ? 'Sending…' : 'Send'}</span>
        </button>
      </form>
      {error && <p className="site-apply-alert" role="alert">{error}</p>}
    </section>
  )
}
