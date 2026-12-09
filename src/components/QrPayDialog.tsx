'use client'
import { useEffect, useRef, useState } from 'react'

type Props = {
  requestId: number
  amount: number
  /** Full certificate fee, when the amount charged now is a demo charge. */
  fee?: number
  onClose: () => void
  onSubmitted: () => void | Promise<void>
}

const peso = (value: number) => '₱' + Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })
export const normalizeReference = (value: string) => value.replace(/[\s-]/g, '').toUpperCase()
export const validReference = (value: string) => /^[A-Z0-9]{6,40}$/.test(normalizeReference(value))

/**
 * Real-money QR Ph payment to the parish's own QR code. The parishioner reports
 * the reference number; the request stays unpaid until parish Staff find that
 * payment in the PayMongo dashboard and confirm it.
 */
export default function QrPayDialog({ requestId, amount, fee, onClose, onSubmitted }: Props) {
  const demo = typeof fee === 'number' && fee > amount
  const [image, setImage] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reference, setReference] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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

  const submit = async () => {
    if (!validReference(reference)) {
      setError('Enter the reference number from your GCash, Maya or bank receipt (6–40 letters and numbers).')
      return
    }
    setError('')
    setBusy(true)
    try {
      const response = await fetch(`/api/backend/api/requests/${requestId}/qrph-claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ referenceNumber: normalizeReference(reference) }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || result?.ok !== true) {
        setError(result?.error || 'Your payment report could not be sent. Please try again.')
        return
      }
      await onSubmitted()
    } catch {
      setError('Connection problem. Check whether your report appears on the request before sending again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="qrpay-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3" onClick={onClose}>
      <div className="flex max-h-[95vh] w-full max-w-lg flex-col overflow-hidden rounded-xl bg-white shadow-xl"
        onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 id="qrpay-title" className="text-lg font-semibold text-slate-900">Pay {peso(amount)} for {code}</h2>
            <p className="mt-1 text-[15px] text-slate-700">Real payment with GCash, Maya or your bank app (QR Ph).</p>
            {demo && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[15px] text-amber-900">
              Certificate fee: <strong>{peso(fee ?? 0)}</strong>. Defense demonstration: you will be charged <strong>{peso(amount)}</strong> only.
              Your receipt shows both amounts.</p>}
          </div>
          <button ref={closeRef} type="button" onClick={onClose}
            className="min-h-11 min-w-11 rounded-lg border border-slate-300 px-4 text-[15px] font-medium text-slate-800">
            Close
          </button>
        </div>
        <div className="space-y-4 overflow-auto p-4">
          <div className="flex justify-center rounded-lg bg-slate-50 p-3">
            {image === 'loading' && <p role="status" className="p-6 text-[15px] text-slate-700">Loading the parish QR code…</p>}
            {image === 'error' && <p role="alert" className="p-6 text-center text-[15px] text-red-700">
              The parish QR code is not available. Please pay at the parish office.</p>}
            {/* eslint-disable-next-line @next/next/no-img-element -- private, no-store image from the authenticated proxy */}
            <img src="/api/backend/api/payment-qr" alt="Parish QR Ph payment code"
              onLoad={() => setImage('ready')} onError={() => setImage('error')}
              className={`h-auto w-full max-w-[280px] ${image === 'ready' ? '' : 'hidden'}`} />
          </div>
          <ol className="list-decimal space-y-1 pl-5 text-[15px] text-slate-800">
            <li>Open GCash, Maya or your bank app and choose <strong>Scan QR</strong> (or Pay QR).</li>
            <li>Scan the code and pay exactly <strong>{peso(amount)}</strong>.</li>
            <li>Copy the <strong>reference number</strong> from your receipt and enter it below.</li>
          </ol>
          <p className="text-[13px] text-slate-600">PayMongo minimums: QR Ph (this code) accepts payments from ₱1. PayMongo online
            checkout for cards and e-wallets needs at least ₱100 per payment.</p>
          <label className="flex flex-col gap-1 text-[15px] font-medium text-slate-800">
            Reference number
            <input type="text" inputMode="text" autoComplete="off" maxLength={48} value={reference}
              onChange={event => setReference(event.target.value.toUpperCase().replace(/[^A-Z0-9\s-]/g, ''))}
              aria-invalid={Boolean(error) || undefined} aria-describedby={error ? 'qrpay-error' : undefined}
              placeholder="e.g. 1012345678901" className="min-h-11 rounded-lg border border-slate-300 px-3 py-2 font-mono text-base" />
          </label>
          {error && <p id="qrpay-error" role="alert" className="text-[15px] text-red-700">{error}</p>}
          <button type="button" disabled={busy || image === 'error'} onClick={() => void submit()}
            className="min-h-11 w-full rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {busy ? 'Sending…' : 'I have paid — send reference'}
          </button>
          <p className="text-sm text-slate-600">
            Send the reference right after paying: Staff match your payment by amount and time. Your
            request is marked paid only after they find it in the parish account, usually within one
            office day. Keep your receipt until then.
          </p>
        </div>
      </div>
    </div>
  )
}
