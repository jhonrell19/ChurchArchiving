'use client'
import { useEffect, useRef, useState } from 'react'

type Props = { requestId: number; onClose: () => void }

/**
 * View-only certificate preview. The image is watermarked by the server
 * ("FOR VIEWING ONLY - NOT AN OFFICIAL CERTIFICATE"). Right-click and drag
 * are discouraged here, but screenshots cannot be prevented: validity rests
 * on the signed, dry-sealed paper released at the parish office.
 */
export default function CertificatePreviewDialog({ requestId, onClose }: Props) {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  const code = 'IFI-REQ-' + String(requestId).padStart(4, '0')

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="preview-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3" onClick={onClose}>
      <div className="flex max-h-[95vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl"
        onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 id="preview-title" className="text-lg font-semibold text-slate-900">Preview of {code}</h2>
            <p className="mt-1 text-[15px] leading-relaxed text-slate-700">
              For viewing only. This is not an official certificate. Collect the signed,
              dry-sealed certificate at the parish office.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}
            className="min-h-11 min-w-11 rounded-lg border border-slate-300 px-4 text-[15px] font-medium text-slate-800">
            Close
          </button>
        </div>
        <div className="overflow-auto bg-slate-100 p-3" onContextMenu={event => event.preventDefault()}>
          {state === 'loading' && <p role="status" className="p-6 text-center text-[15px] text-slate-700">Preparing preview…</p>}
          {state === 'error' && (
            <p role="alert" className="p-6 text-center text-[15px] text-red-700">
              The preview is not available right now. Please ask the parish office.
            </p>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element -- private, no-store image from the authenticated proxy */}
          <img
            src={`/api/backend/api/requests/${requestId}/preview`}
            alt={`Watermarked preview of certificate ${code}, marked for viewing only`}
            draggable={false}
            onLoad={() => setState('ready')}
            onError={() => setState('error')}
            className={`mx-auto w-full max-w-[1000px] select-none ${state === 'ready' ? '' : 'hidden'}`}
          />
        </div>
      </div>
    </div>
  )
}
