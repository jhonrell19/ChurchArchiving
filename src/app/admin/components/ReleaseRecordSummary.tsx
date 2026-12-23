'use client'
import { useEffect, useState } from 'react'
import { formatFullDate } from '@/lib/fullDate'

export const RELEASE_RELATIONSHIPS = ['Requester', 'Authorized representative', 'Parent or guardian'] as const
export type ReleaseRelationship = typeof RELEASE_RELATIONSHIPS[number]
export type ReleaseForm = { name: string; relationship: ReleaseRelationship; idChecked: boolean; proof: File | null }
export const EMPTY_RELEASE_FORM: ReleaseForm = { name: '', relationship: 'Requester', idChecked: false, proof: null }
/** Photo or scan of the signed claim slip or the recipient's ID (JPG, PNG or PDF, up to 10 MB). */
export const PICKUP_PROOF_MAX_MB = 10

type ReleaseRecord =
  | { recorded: false }
  | { recorded: true; releasedToName: string; releasedToRelationship: string; idChecked: boolean;
      releasedBy: string; releasedAt: string | null; hasProof?: boolean }

/** Staff view of who received the paper certificate. Older releases show "not recorded". */
export default function ReleaseRecordSummary({ requestId }: { requestId: number }) {
  const [record, setRecord] = useState<ReleaseRecord | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    fetch(`/api/backend/api/requests/${requestId}/release-record`, { cache: 'no-store', signal: abort.signal })
      .then(async res => {
        if (!res.ok) throw new Error(String(res.status))
        setRecord(await res.json())
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [requestId])

  if (failed) return <p className="text-sm text-amber-900">Released. The release record could not be loaded.</p>
  if (!record) return <p role="status" className="text-sm text-slate-600">Loading release record…</p>
  if (!record.recorded) {
    return <p className="text-sm text-slate-700">Released before recipient recording began. Recipient not recorded.</p>
  }
  const when = record.releasedAt ? formatFullDate(record.releasedAt) : 'time not recorded'
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-emerald-800">
        Released at the parish office to {record.releasedToName} ({record.releasedToRelationship.toLowerCase()}),
        ID checked, by {record.releasedBy}, {when}.
      </p>
      {record.hasProof && (
        <a href={`/api/backend/api/requests/${requestId}/release-proof`} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50">
          View proof of pickup
        </a>
      )}
    </div>
  )
}
