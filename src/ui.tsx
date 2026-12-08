import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export function Field({ id, label, required, span = 6, children }: { id: string; label: string; required?: boolean; span?: number; children: ReactNode }) {
  return (
    <div className={'c' + span}>
      <label htmlFor={id}>{label}{required && <> <b>*</b></>}</label>
      {children}
    </div>
  )
}

export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [open, onClose])
  if (!open) return null
  // Rendered at <body> level so a dialog's form is never nested inside a page form
  return createPortal(
    <div className="dlg on" role="dialog" aria-modal="true" aria-label={title} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="sheet">
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  )
}

// Promise-based confirm dialog
export function useConfirm() {
  const [state, setState] = useState<{ text: string; yes: string; resolve: (v: boolean) => void } | null>(null)
  const yes = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (state) yes.current?.focus() }, [state])
  const ask = (text: string, yesLabel = 'Slett') => new Promise<boolean>(resolve => setState({ text, yes: yesLabel, resolve }))
  const done = (v: boolean) => { state?.resolve(v); setState(null) }
  const node = (
    <Dialog open={!!state} onClose={() => done(false)} title={state?.text ?? ''}>
      <div className="row">
        <button type="button" onClick={() => done(false)}>Avbryt</button>
        <button type="button" className="pri" ref={yes} onClick={() => done(true)}>{state?.yes}</button>
      </div>
    </Dialog>
  )
  return { ask, node }
}
