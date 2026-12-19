'use client'
import { useEffect, useRef } from 'react'

/**
 * After pickup, the parishioner can look at their certificate again.
 * Viewing only: a watermarked, reduced-size image with no download or print
 * button; right-click, dragging and printing the page are blocked. The stamped
 * original from the parish office remains the official copy.
 */
export default function CertificateViewDialog({ image, label, onClose }: { image: string; label: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current()
      // Block the browser's save and print shortcuts while the certificate is open.
      if ((event.ctrlKey || event.metaKey) && ['s', 'p'].includes(event.key.toLowerCase())) event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.body.classList.add('certificate-view-open')
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      document.body.classList.remove('certificate-view-open')
    }
  }, [])

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="certificate-view-title"
      className="certificate-view fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-2 sm:p-4">
      <div className="flex max-h-[96vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 id="certificate-view-title" className="text-xl font-semibold text-slate-900">Your {label}</h2>
            <p className="mt-1 text-[16px] leading-relaxed text-slate-700">
              For viewing only. The signed and stamped copy you picked up is your official certificate.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}
            className="min-h-12 min-w-12 rounded-lg border-2 border-slate-400 px-4 text-[17px] font-semibold text-slate-800">
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-3" onContextMenu={event => event.preventDefault()}>
          {/* eslint-disable-next-line @next/next/no-img-element -- watermarked data URL from the server, viewing only */}
          <img src={image} alt={`${label}, marked for viewing only`} draggable={false}
            onDragStart={event => event.preventDefault()}
            className="pointer-events-none mx-auto w-full max-w-[900px] select-none rounded border border-slate-300 bg-white" />
        </div>
      </div>
    </div>
  )
}
