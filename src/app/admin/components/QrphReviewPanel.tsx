'use client'

import { useState } from 'react'
import { useFeedback } from '@/components/ui/FeedbackProvider'

export type QrphClaim = {
  id: number
  referenceNumber: string
  amount: number
  status: 'submitted' | 'confirmed' | 'rejected' | 'reversed'
  submittedAt: string | null
  reviewedAt: string | null
  reviewNote: string | null
}

type Props = {
  requestId: number
  status: string
  paymentStatus: string
  paymentMethod: string | null
  totalFee: number
  /** Amount the parishioner was asked to pay (a demo charge when enabled). */
  amountDue?: number
  claim: QrphClaim | null | undefined
  onSaved: () => Promise<void>
}

const peso = (value: number) => '₱' + Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })
const when = (iso: string | null) => iso
  ? new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })
  : '—'

/** Staff check a parishioner's QR Ph transfer against the parish PayMongo dashboard.
 * The parishioner's report alone never marks the request paid. */
export default function QrphReviewPanel({
  requestId, status, paymentStatus, paymentMethod, totalFee, amountDue, claim, onSaved,
}: Props) {
  const { toast, confirmAction } = useFeedback()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const open = claim?.status === 'submitted'
  const confirmedQr = paymentStatus === 'Paid' && paymentMethod === 'QRPH_VERIFIED' && claim?.status === 'confirmed'
  if (!claim || (!open && !confirmedQr)) return null
  const unreleased = status === 'Approved' || status === 'Ready'
  const cents = (value: number) => Math.round(value * 100)
  const feeChanged = open && cents(claim.amount) !== cents(totalFee) &&
    (amountDue === undefined || cents(claim.amount) !== cents(amountDue))
  const demoCharge = cents(claim.amount) < cents(totalFee) && !feeChanged

  const send = async (action: 'confirm' | 'reject' | 'reverse') => {
    const text = note.trim()
    if (text.length < 5 || text.length > 500) {
      toast.warning('Write a short note (5–500 characters) about what you checked in PayMongo.')
      return
    }
    const message = action === 'confirm'
      ? `Confirm that the parish PayMongo dashboard shows a received QR Ph payment with reference ${claim.referenceNumber} for exactly ${peso(claim.amount)}? The request will be marked paid.`
      : action === 'reject'
        ? 'Reject this payment report? The parishioner will be asked to check the reference or pay again.'
        : 'Reverse this confirmed QR Ph payment? The request will need payment again. Do this only for an approved correction or refund.'
    if (!(await confirmAction(message))) return
    setBusy(true)
    try {
      const response = await fetch(`/api/backend/api/requests/${requestId}/qrph-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: text }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || result?.ok !== true) {
        toast.error(result?.error || 'The review could not be saved.')
        return
      }
      setNote('')
      await onSaved()
      toast.success(action === 'confirm' ? 'QR Ph payment confirmed. The request is now paid.'
        : action === 'reject' ? 'Payment report rejected.' : 'QR Ph payment reversed.')
    } catch {
      toast.error('The review status is uncertain. Refresh the request before trying again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-violet-200 bg-violet-50/60 p-4 sm:p-5"
      aria-label="QR Ph payment check">
      <h4 className="text-base font-semibold text-slate-900">
        {open ? 'Check a QR Ph payment' : 'QR Ph payment confirmed'}
      </h4>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div><dt className="text-slate-600">Reference number</dt>
          <dd className="font-mono text-base font-semibold text-slate-900">{claim.referenceNumber}</dd></div>
        <div><dt className="text-slate-600">Amount to find</dt>
          <dd className="text-base font-semibold text-slate-900">{peso(claim.amount)}</dd>
          {demoCharge && <dd className="text-xs text-slate-600">Demo charge for a {peso(totalFee)} certificate fee</dd>}</div>
        <div><dt className="text-slate-600">{open ? 'Reported' : 'Confirmed'}</dt>
          <dd className="text-slate-900">{when(open ? claim.submittedAt : claim.reviewedAt)}</dd></div>
      </dl>
      {open && <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>Open the parish PayMongo dashboard → <strong>Payments</strong> (or check the PayMongo SMS on the office phone).</li>
        <li>Find a <strong>PAID</strong> QR Ph payment of <strong>exactly {peso(claim.amount)}</strong>, made shortly
          before {when(claim.submittedAt)}, that no other request has used.</li>
        <li>The parishioner&apos;s GCash/Maya/bank reference usually differs from PayMongo&apos;s own Ref Num,
          so match by <strong>amount and time</strong>. Write PayMongo&apos;s payment ID or Ref Num in the note.</li>
        <li>Confirm only if you find it. A screenshot from the parishioner is not proof.</li>
      </ol>}
      {feeChanged && <p role="alert" className="rounded-lg bg-amber-100 p-2 text-sm text-amber-900">
        The fee changed to {peso(totalFee)} after this report. Reject it and ask the parishioner to pay the current amount.
      </p>}
      {(open || unreleased) && <>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-800">
          {open ? 'What you checked' : 'Reason for reversal'}
          <textarea rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)}
            placeholder={open ? 'PayMongo Ref Num 099662 (pay_…), ₱1.00, paid 2 Dec 10:35 PM' : 'Refunded to parishioner; approved by parish priest'}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-base" />
        </label>
        {open && <p className="text-xs text-slate-600">If you reject, the parishioner sees this note.</p>}
        <div className="flex flex-wrap gap-2">
          {open ? <>
            <button type="button" disabled={busy || feeChanged || !unreleased} onClick={() => void send('confirm')}
              className="min-h-11 rounded-lg bg-emerald-800 px-4 py-2 font-semibold text-white disabled:opacity-50">
              {busy ? 'Saving…' : 'Confirm payment received'}
            </button>
            <button type="button" disabled={busy} onClick={() => void send('reject')}
              className="min-h-11 rounded-lg border border-red-300 bg-white px-4 py-2 font-semibold text-red-800 disabled:opacity-50">
              Not found — reject
            </button>
          </> : <button type="button" disabled={busy} onClick={() => void send('reverse')}
            className="min-h-11 rounded-lg bg-amber-800 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {busy ? 'Saving…' : 'Reverse this payment'}
          </button>}
        </div>
      </>}
    </section>
  )
}
