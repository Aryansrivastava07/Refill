import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
export function Dialog({ title, close, children, busy = false }: { title: string, close: () => void, children: ReactNode, busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close() }, [])
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); if (!busy) close() }}><div className="spread"><h2 id="dialog-title">{title}</h2><button disabled={busy} aria-label="Close dialog" onClick={close}><X/></button></div>{children}</dialog>
}
