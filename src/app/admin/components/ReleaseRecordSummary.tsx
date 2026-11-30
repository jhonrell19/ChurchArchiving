'use client'
import { useEffect, useState } from 'react'

export const RELEASE_RELATIONSHIPS = ['Requester', 'Authorized representative', 'Parent or guardian'] as const
export type ReleaseRelationship = typeof RELEASE_RELATIONSHIPS[number]
export type ReleaseForm = { name: string; relationship: ReleaseRelationship; idChecked: boolean }
export const EMPTY_RELEASE_FORM: ReleaseForm = { name: '', relationship: 'Requester', idChecked: false }

type ReleaseRecord =
  | { recorded: false }
  | { recorded: true; releasedToName: string; releasedToRelationship: string; idChecked: boolean;
      releasedBy: string; releasedAt: string | null }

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
  const when = record.releasedAt ? new Date(record.releasedAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : 'time not recorded'
  return (
    <p className="text-sm font-semibold text-emerald-800">
      Released at the parish office to {record.releasedToName} ({record.releasedToRelationship.toLowerCase()}),
      ID checked, by {record.releasedBy}, {when}.
    </p>
  )
}
