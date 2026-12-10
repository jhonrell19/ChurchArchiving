'use client'
import { useEffect, useRef } from 'react'

type Props = {
  image: string
  documentLabel: string
  note: string
  onNoteChange: (value: string) => void
  onSend: () => void
  onClose: () => void
  sending: boolean
  error?: string
}

/**
 * Shown right after "Find My Record". The parishioner sees the certificate
 * for viewing only, may leave a note if something looks wrong, then sends a
 * request to pick up the stamped original at the parish office.
 */
export default function RecordPreviewDialog({ image, documentLabel, note, onNoteChange, onSend, onClose, sending, error }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = overflow }
  }, [])

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="record-preview-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-2 sm:p-4">
      <div className="flex max-h-[96vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 id="record-preview-title" className="text-xl font-semibold text-slate-900">We found your {documentLabel}</h2>
            <p className="mt-1 text-[17px] leading-relaxed text-slate-700">
              Please check every detail. This copy is for viewing only.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose}
            className="min-h-12 min-w-12 rounded-lg border-2 border-slate-400 px-4 text-[17px] font-semibold text-slate-800">
            Close
          </button>
        </div>

        <div className="grid min-h-0 flex-1 gap-0 overflow-auto lg:grid-cols-[1fr_320px] lg:overflow-hidden">
          <div className="bg-slate-100 p-3 lg:overflow-auto" onContextMenu={event => event.preventDefault()}>
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL returned by the archive search */}
            <img src={image} alt={`Preview of the ${documentLabel}, marked for viewing only`} draggable={false}
              className="mx-auto w-full max-w-[900px] select-none rounded border border-slate-300 bg-white" />
          </div>

          <div className="flex flex-col gap-4 border-t border-slate-200 p-4 lg:border-l lg:border-t-0 lg:overflow-auto">
            <div className="rounded-lg bg-amber-50 p-3 text-[16px] leading-relaxed text-amber-950">
              <p className="font-semibold">Is something wrong?</p>
              <p className="mt-1">Write it below, for example a misspelled name or a wrong date. The parish staff will check the record book.</p>
            </div>
            <label className="block text-[16px] font-semibold text-slate-900">
              Note for the parish staff <span className="font-normal text-slate-600">(optional)</span>
              <textarea rows={4} maxLength={180} value={note} onChange={event => onNoteChange(event.target.value)}
                placeholder="Example: My mother’s name should be spelled Ma. Luisa"
                className="mt-2 w-full resize-none rounded-lg border-2 border-slate-300 p-3 text-[17px] font-normal" />
            </label>
            <div className="rounded-lg bg-slate-50 p-3 text-[16px] leading-relaxed text-slate-800">
              <p className="font-semibold">What happens next</p>
              <ol className="mt-1 list-decimal space-y-1 pl-5">
                <li>Send your request.</li>
                <li>The parish prepares the signed certificate with the official stamp.</li>
                <li>We notify you when it is ready. Bring a valid ID to pick it up.</li>
              </ol>
            </div>
            {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-[16px] text-red-800">{error}</p>}
            <button type="button" onClick={onSend} disabled={sending}
              className="flex min-h-14 items-center justify-center gap-2 rounded-lg bg-navy px-5 text-[18px] font-semibold text-white disabled:opacity-60">
              <i className="ti ti-send text-[20px]" aria-hidden="true" />
              {sending ? 'Sending…' : 'Send Request for Pickup'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
