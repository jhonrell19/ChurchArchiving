'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Staff request view as a panel sliding in from the right. The request list
 * stays where it was behind a dimmed backdrop, so staff never lose their place.
 * Closes with the ✕ button, the Esc key or a click on the dimmed area.
 */
export default function RequestSidePanel({ title, subtitle, onClose, children }: {
  title: string
  subtitle: string
  onClose: () => void
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  // The parent passes a new onClose on every render; keep the latest one without re-running setup.
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      // Esc closes the panel, but not while a confirmation box is open on top of it.
      if (event.key !== 'Escape' || !panelRef.current?.contains(document.activeElement)) return
      onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      opener?.focus?.()
    }
  }, [])

  // Keep keyboard focus inside the panel while it is open.
  const trapFocus = (event: React.KeyboardEvent) => {
    if (event.key !== 'Tab' || !panelRef.current) return
    const focusable = panelRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    if (!focusable.length) return
    const first = focusable[0], last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return createPortal(
    <div className="fixed inset-0 z-[1100] flex justify-end">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-950/45 request-panel-backdrop" onClick={onClose} />
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="request-panel-title" onKeyDown={trapFocus}
        className="request-panel relative flex h-full w-full flex-col bg-slate-50 shadow-2xl md:w-[min(64rem,72vw)]">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-5 py-4">
          <div className="min-w-0">
            <h2 id="request-panel-title" className="font-display text-xl font-semibold text-[var(--color-wine)]">{title}</h2>
            <p className="mt-0.5 text-sm text-slate-600">{subtitle}</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}
            className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-base font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
            <span aria-hidden="true">✕</span> Close
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
