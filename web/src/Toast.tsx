import { useEffect, useRef, useSyncExternalStore } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'

export type ToastTone = 'success' | 'error' | 'info'

export type ToastItem = {
  id: number
  message: string
  tone: ToastTone
}

let nextId = 1
let items: ToastItem[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function dismissToast(id: number) {
  items = items.filter(t => t.id !== id)
  emit()
}

export function showToast(message: string, tone: ToastTone = 'info') {
  const text = message.trim()
  if (!text) return
  const id = nextId++
  items = [...items.slice(-3), { id, message: text, tone }]
  emit()
  const duration = tone === 'error' ? 7000 : 4500
  window.setTimeout(() => dismissToast(id), duration)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot() {
  return items
}

export function ToastHost() {
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = hostRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null
    if (!el || typeof el.showPopover !== 'function') return
    try {
      if (list.length > 0 && !el.matches(':popover-open')) el.showPopover()
      else if (!list.length && el.matches(':popover-open')) el.hidePopover?.()
    } catch {
      /* Fallback to fixed positioning when popover API is unavailable */
    }
  }, [list.length])
  if (!list.length) return null
  return <div ref={hostRef} popover="manual" className="toast-stack" aria-live="polite" aria-relevant="additions text">
    {list.map(t => {
      const Icon = t.tone === 'error' ? AlertCircle : t.tone === 'success' ? CheckCircle2 : Info
      return <div key={t.id} role={t.tone === 'error' ? 'alert' : 'status'} className={'toast-item toast-' + t.tone}>
        <Icon size={18} aria-hidden="true"/>
        <span>{t.message}</span>
        <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => dismissToast(t.id)}>
          <X size={15}/>
        </button>
      </div>
    })}
  </div>
}
