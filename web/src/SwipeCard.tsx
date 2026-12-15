import { useRef, useState, type ReactNode } from 'react'

type Props = {
  active: boolean
  remaining: number
  busy?: boolean
  onDecision: (pick: boolean) => void
  children: ReactNode
}

export function SwipeCard({ active, remaining, busy, onDecision, children }: Props) {
  const start = useRef<{ x: number, y: number, id: number } | null>(null)
  const [offset, setOffset] = useState(0)
  function reset() { start.current = null; setOffset(0) }

  return <article className="panel lead-card" style={offset ? { transform: 'translateX(' + offset + 'px) rotate(' + offset / 25 + 'deg)' } : undefined}
    onPointerDown={e => {
      if (!active || busy || !e.isPrimary || e.button !== 0 || (e.target as Element).closest('a,button,input')) return
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (start.current?.id === e.pointerId) setOffset(Math.max(-110, Math.min(110, e.clientX - start.current.x)))
    }}
    onPointerCancel={reset}
    onLostPointerCapture={reset}
    onPointerUp={e => {
      const origin = start.current
      reset()
      if (!origin || origin.id !== e.pointerId || busy) return
      const dx = e.clientX - origin.x
      if (Math.abs(dx) >= 64 && Math.abs(dx) > Math.abs(e.clientY - origin.y) * 1.5) onDecision(dx > 0)
    }}>
    {active && <div className="deck-count">{offset > 63 ? 'Auto apply' : offset < -63 ? 'Skip' : remaining + ' left to review'}</div>}
    {children}
    {active && <div className="swipe-actions">
      <button disabled={busy} onClick={() => onDecision(false)}>← Skip</button>
      <button disabled={busy} className="primary" onClick={() => onDecision(true)}>Auto apply →</button>
    </div>}
  </article>
}
