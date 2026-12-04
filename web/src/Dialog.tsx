import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
export function Dialog({ title, close, children }: { title: string, close: () => void, children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close() }, [])
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={close}><div className="spread"><h2 id="dialog-title">{title}</h2><button aria-label="Close dialog" onClick={close}><X/></button></div>{children}</dialog>
}
