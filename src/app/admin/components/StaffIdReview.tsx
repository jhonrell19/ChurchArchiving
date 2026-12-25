'use client'
// Staff review of the requester's uploaded government ID, before approval.
// The photo starts blurred; "Reveal ID" opens it and the system records who
// opened it and when. Accept/Reject is only possible after revealing it.
import { useCallback, useEffect, useState } from 'react'
import { useFeedback } from '@/components/ui/FeedbackProvider'
import { formatFullDate } from '@/lib/fullDate'

type Doc = { id: number; idType: string; idLast4: string; reviewStatus: 'Pending' | 'Accepted' | 'Rejected';
  reviewReason: string | null; uploadedAt: string | null; photoDeleted: boolean; nameOnId: string;
  idExpiry: string | null; expired: boolean; nameMatchesRequester: boolean; reviewedBy: string | null;
  reviewedAt: string | null; hasPhoto: boolean; viewedBy: { by: string; at: string | null; purpose: string }[] }
type Info = { required: boolean; rejectReasons: string[]; requesterName: string; documents: Doc[] }

export default function StaffIdReview({ requestId, onAcceptedChange }:
  { requestId: number; onAcceptedChange?: (accepted: boolean) => void }) {
  const { toast } = useFeedback()
  const [info, setInfo] = useState<Info | null>(null)
  const [revealed, setRevealed] = useState<Record<number, string>>({})
  const [reject, setReject] = useState({ open: false, reason: '', note: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/id-document`, { cache: 'no-store' })
      if (res.ok) setInfo(await res.json())
    } catch { /* shown as unavailable below */ }
  }, [requestId])
  useEffect(() => { void load() }, [load])
  const latest = info?.documents[0]
  useEffect(() => { onAcceptedChange?.(latest?.reviewStatus === 'Accepted' || (!!info && !info.required && !latest)) },
    [info, latest, onAcceptedChange])

  if (!info) return <p role="status" className="text-sm text-slate-600">Loading the requester&apos;s ID…</p>
  if (!latest) {
    return info.required
      ? <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[15px] text-amber-950">
          The requester has not uploaded their ID yet. They see an &quot;Upload your ID&quot; prompt in My Requests. Approval stays locked until an ID is accepted.
        </p>
      : null
  }

  // Full photo: the server records this view (who, when, why) before sending it.
  const reveal = (doc: Doc) => setRevealed(r => ({ ...r, [doc.id]: `/api/backend/api/id-documents/${doc.id}/photo?purpose=review&t=${Date.now()}` }))

  async function decide(decision: 'Accepted' | 'Rejected') {
    if (!latest) return
    setBusy(true)
    try {
      const res = await fetch(`/api/backend/api/id-documents/${latest.id}/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(decision === 'Accepted' ? { decision } : { decision, reason: reject.reason, note: reject.note }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'The decision could not be saved.'); return }
      toast.success(decision === 'Accepted' ? 'ID accepted. You can approve the request once the record is verified.'
                                            : 'ID rejected. The requester is asked to upload a valid ID.')
      setReject({ open: false, reason: '', note: '' })
      await load()
    } catch { toast.error('Unable to reach the parish system.') } finally { setBusy(false) }
  }

  const tick = (ok: boolean) => ok ? '✓' : '⚠'
  return (
    <section aria-label="Requester's ID" className="space-y-3 rounded-lg border border-slate-300 bg-white p-4">
      <h4 className="text-base font-semibold text-slate-900">Requester&apos;s government ID</h4>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="shrink-0">
          {latest.hasPhoto ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- private ID photo streamed by the API */}
              <img alt={revealed[latest.id] ? 'Requester ID photo' : 'Requester ID photo, blurred'}
                src={revealed[latest.id] || `/api/backend/api/id-documents/${latest.id}/photo?view=blur`}
                className="max-h-56 w-72 rounded-lg border border-slate-300 object-contain" />
              {!revealed[latest.id] && <button type="button" className="portal-secondary-btn mt-2 min-h-11 px-4" onClick={() => reveal(latest)}>
                Reveal ID (recorded)</button>}
            </>
          ) : <p className="text-sm text-slate-600">Photo deleted after the 7-day retention period.</p>}
        </div>
        <dl className="grid flex-1 grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[15px]">
          <dt className="font-semibold">ID</dt><dd>{latest.idType} ending {latest.idLast4}</dd>
          <dt className="font-semibold">Name on ID</dt>
          <dd>{latest.nameOnId} <span className={latest.nameMatchesRequester ? 'text-emerald-800' : 'text-red-700'}>
            {tick(latest.nameMatchesRequester)} {latest.nameMatchesRequester ? 'matches the requester' : `does not match the requester (${info.requesterName})`}</span></dd>
          <dt className="font-semibold">Expiry</dt>
          <dd>{latest.idExpiry ? <span className={latest.expired ? 'text-red-700' : 'text-emerald-800'}>
            {tick(!latest.expired)} {formatFullDate(latest.idExpiry + 'T12:00:00+08:00').replace(/ at .*$/, '')}{latest.expired ? ' (expired)' : ''}</span> : 'No expiry date on this ID type'}</dd>
          <dt className="font-semibold">Uploaded</dt><dd>{formatFullDate(latest.uploadedAt)}</dd>
          <dt className="font-semibold">Status</dt>
          <dd>{latest.reviewStatus === 'Pending' ? 'Waiting for your review'
            : `${latest.reviewStatus} by ${latest.reviewedBy}, ${formatFullDate(latest.reviewedAt)}${latest.reviewReason ? ` (${latest.reviewReason})` : ''}`}</dd>
        </dl>
      </div>
      <p className="text-sm text-slate-700">Check the photo against the details: same name and number, not expired, not edited or a photo of a screen.
        Compare the face with the person at pickup.</p>
      {latest.viewedBy.length > 0 && <p className="text-sm text-slate-600">Opened by: {latest.viewedBy.map(v => `${v.by} (${v.purpose}, ${formatFullDate(v.at)})`).join('; ')}</p>}
      {latest.reviewStatus === 'Pending' && (reject.open ? (
        <div className="space-y-2 rounded-lg border border-red-200 p-3">
          <label className="block text-[15px]">Why is the ID not accepted?
            <select className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3" value={reject.reason}
              onChange={e => setReject(r => ({ ...r, reason: e.target.value }))}>
              <option value="">Choose a reason</option>
              {info.rejectReasons.map(r => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label className="block text-[15px]">Note to the requester (optional)
            <input className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3" maxLength={300}
              value={reject.note} onChange={e => setReject(r => ({ ...r, note: e.target.value }))} />
          </label>
          <div className="flex gap-2">
            <button type="button" className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-60"
              disabled={busy || !reject.reason} onClick={() => void decide('Rejected')}>Reject ID</button>
            <button type="button" className="min-h-11 rounded-lg border px-4" onClick={() => setReject({ open: false, reason: '', note: '' })}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="portal-primary-btn min-h-11 px-4" disabled={busy || !revealed[latest.id]}
            onClick={() => void decide('Accepted')}>Accept ID</button>
          <button type="button" className="portal-secondary-btn min-h-11 px-4" disabled={busy || !revealed[latest.id]}
            onClick={() => setReject(r => ({ ...r, open: true }))}>Reject ID</button>
          {!revealed[latest.id] && <span className="self-center text-sm text-slate-600">Reveal the ID to decide.</span>}
        </div>
      ))}
      {info.documents.length > 1 && <details className="text-sm text-slate-700">
        <summary>Earlier uploads ({info.documents.length - 1})</summary>
        <ul>{info.documents.slice(1).map(d => <li key={d.id}>{d.idType} ending {d.idLast4}: {d.reviewStatus}{d.reviewReason ? ` (${d.reviewReason})` : ''}, {formatFullDate(d.uploadedAt)}</li>)}</ul>
      </details>}
    </section>
  )
}
