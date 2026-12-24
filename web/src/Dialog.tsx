import { useEffect, useRef, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { X } from 'lucide-react'

export function Dialog({
  title,
  subtitle,
  close,
  children,
  busy = false,
}: {
  title: string
  subtitle?: string
  close: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); if (!busy) close() }}>
      <motion.div
        className="dialog-body"
        initial={{ opacity: 0, y: 10, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
      >
        <div className="spread dialog-head">
          <div className="dialog-title-wrap">
            <h2 id="dialog-title">{title}</h2>
            {subtitle && <p className="dialog-subtitle">{subtitle}</p>}
          </div>
          <button type="button" className="stitch-icon-btn dialog-close" disabled={busy} aria-label="Close modal" onClick={close}>
            <X size={18} />
          </button>
        </div>
        {children}
      </motion.div>
    </dialog>
  )
}
