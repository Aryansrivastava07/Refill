import { useRef, useState, type ReactNode } from 'react'
import { animate, motion, useDragControls, useMotionValue, useReducedMotion, useTransform } from 'motion/react'

type Props = {
  active: boolean
  behind?: boolean
  remaining?: number
  busy?: boolean
  onDetails?: () => void
  onDecision: (pick: boolean, exit: Promise<void>) => void | Promise<void>
  children: ReactNode
}

export function SwipeCard({ active, behind = false, busy, onDetails, onDecision, children }: Props) {
  const card = useRef<HTMLElement>(null)
  const locked = useRef(false)
  const [leaving, setLeaving] = useState(false)
  const reduced = useReducedMotion()
  const x = useMotionValue(0)
  const rotation = useTransform(x, [-450, 0, 450], [-10, 0, 10])
  const applyOpacity = useTransform(x, [20, 90], [0, 1])
  const skipOpacity = useTransform(x, [-90, -20], [1, 0])
  const controls = useDragControls()

  async function decide(pick: boolean) {
    if (busy || locked.current || behind) return
    locked.current = true
    setLeaving(true)
    const distance = (window.innerWidth + (card.current?.clientWidth || 640)) / 2 + 80
    const exit = animate(x, pick ? distance : -distance, {
      duration: reduced ? 0 : 0.24, ease: [0.2, 0, 0, 1],
    }).then(() => {})
    try {
      await onDecision(pick, exit)
    } catch {
      await exit
      await animate(x, 0, { duration: reduced ? 0 : 0.22 })
      locked.current = false
      setLeaving(false)
    }
  }

  if (!active) return <article className="stitch-lead-card">{children}</article>
  return (
    <motion.article
      ref={card}
      className="stitch-swipe-card deck-layer"
      data-behind={behind}
      inert={behind || leaving}
      aria-hidden={behind || undefined}
      style={{ x, rotate: reduced ? 0 : rotation, transformOrigin: '50% 85%' }}
      animate={{ scale: behind ? 0.965 : 1, y: behind ? 10 : 0 }}
      transition={{ duration: reduced ? 0 : 0.22, ease: [0.2, 0, 0, 1] }}
      drag={behind || leaving ? false : 'x'}
      dragControls={controls}
      dragListener={false}
      dragMomentum={false}
      onPointerDown={e => {
        if (behind || busy || locked.current || !e.isPrimary || e.button !== 0 || (e.target as Element).closest('button,a,input,select,textarea,summary')) return
        x.stop()
        controls.start(e)
      }}
      onDragEnd={(e, info) => {
        if (locked.current) return
        const dx = info.offset.x
        const far = Math.abs(dx) >= Math.min(110, (card.current?.clientWidth || 450) * 0.21)
        const flick = Math.abs(dx) > 18 && dx * info.velocity.x > 0 && Math.abs(info.velocity.x) > 620
        if (!e.type.includes('cancel') && Math.abs(dx) > Math.abs(info.offset.y) && (far || flick)) void decide(dx > 0)
        else void animate(x, 0, reduced ? { duration: 0 } : { type: 'spring', stiffness: 510, damping: 37 })
      }}
    >
      <motion.span aria-hidden="true" className="swipe-label pick" style={{ opacity: applyOpacity }}>Auto apply</motion.span>
      <motion.span aria-hidden="true" className="swipe-label pass" style={{ opacity: skipOpacity }}>Skip</motion.span>
      {children}
      <footer className="stitch-swipe-footer">
        <div className="stitch-swipe-buttons">
          <button type="button" className="stitch-btn-outline pill-btn stitch-flex-1 stitch-btn-lg" disabled={busy || leaving} onClick={() => void decide(false)}>
            ← Skip
          </button>
          <button type="button" className="stitch-btn-primary pill-btn stitch-flex-1 stitch-btn-lg" disabled={busy || leaving} onClick={() => void decide(true)}>
            Auto apply →
          </button>
        </div>
        {onDetails && (
          <div className="stitch-swipe-details-link">
            <button type="button" className="stitch-text-btn" onClick={onDetails}>Details</button>
          </div>
        )}
      </footer>
    </motion.article>
  )
}
