'use client'
// Main Administrator follow-up of suspected fraud at certificate pickup. An Open
// report blocks release; resolving it records the outcome (who, when, what was done).
import { useCallback, useEffect, useState } from 'react'
import OfficeHeading from '@/components/OfficeHeading'
import { formatFullDate } from '@/lib/fullDate'

type Report = { id: number; requestId: number; reason: string; details: string; reportedBy: string;
  reportedAt: string | null; status: 'Open' | 'Resolved'; resolution: string | null; resolvedBy: string | null;
  resolvedAt: string | null }
const code = (id: number) => 'IFI-REQ-' + String(id).padStart(4, '0')

export default function FraudReports() {
  const [reports, setReports] = useState<Report[] | null>(null)
  const [message, setMessage] = useState('')
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/backend/api/fraud-reports', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setMessage(data.error || 'Reports could not be loaded.'); return }
      setReports(data.reports); setMessage('')
    } catch { setMessage('Unable to reach the parish system.') }
  }, [])
  useEffect(() => { void load() }, [load])

  async function resolve(id: number) {
    setBusy(id)
    try {
      const res = await fetch(`/api/backend/api/fraud-reports/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution: drafts[id] || '' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setMessage(data.error || 'The report could not be resolved.'); return }
      setDrafts(d => ({ ...d, [id]: '' }))
      setMessage('Report resolved. The request can be verified and released again if appropriate.')
      await load()
    } catch { setMessage('Unable to reach the parish system.') } finally { setBusy(0) }
  }

  const open = reports?.filter(r => r.status === 'Open') ?? []
  return <main className="office-page administration-photo">
    <section className="parish-workspace">
      <OfficeHeading title="Suspected fraud reports" />
      <p>Reports filed by Church Staff when an ID at pickup did not match or looked altered. While a report is open,
        the certificate cannot be released. Record what was done, for example: requester contacted, reported to the
        barangay or police, or false alarm.</p>
      {message && <p role="status">{message}</p>}
      {!reports ? <p role="status">Loading reports…</p> : reports.length === 0 ? <p>No reports. Nothing to follow up.</p> : <>
        <p><b>{open.length}</b> open · {reports.length - open.length} resolved</p>
        <ul className="space-y-3">
          {reports.map(r => <li key={r.id} className={`rounded-lg border p-4 ${r.status === 'Open' ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}>
            <p className="font-semibold">{r.status === 'Open' ? 'OPEN' : 'Resolved'} · Report #{r.id} · {code(r.requestId)} · {r.reason}</p>
            <p className="mt-1">{r.details}</p>
            <p className="mt-1 text-sm text-slate-700">Reported by {r.reportedBy}, {formatFullDate(r.reportedAt)}</p>
            {r.status === 'Resolved'
              ? <p className="mt-2 text-sm"><b>Outcome:</b> {r.resolution} ({r.resolvedBy}, {formatFullDate(r.resolvedAt)})</p>
              : <div className="mt-2 space-y-2">
                  <label className="block text-[15px]">Outcome and action taken
                    <textarea rows={2} maxLength={1000} className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
                      value={drafts[r.id] || ''} onChange={e => setDrafts(d => ({ ...d, [r.id]: e.target.value }))} />
                  </label>
                  <button type="button" className="portal-primary-btn min-h-11 px-4"
                    disabled={busy === r.id || (drafts[r.id] || '').trim().length < 10} onClick={() => void resolve(r.id)}>
                    Mark resolved
                  </button>
                </div>}
          </li>)}
        </ul>
      </>}
    </section>
  </main>
}
