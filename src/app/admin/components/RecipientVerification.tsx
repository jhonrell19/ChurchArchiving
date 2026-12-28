'use client'
// Verify recipient (panel revision, 23 Dec 2026). A ticked box is not proof:
// the server checks the presented government ID against the request (registered
// ID number, name, expiry, PhilSys Check for the National ID). Every attempt is
// stored with who checked it. Only a passed check unlocks "Record pickup".
import { useCallback, useEffect, useState } from 'react'
import { useFeedback } from '@/components/ui/FeedbackProvider'
import { formatFullDate } from '@/lib/fullDate'

type Check = { check: string; ok: boolean; detail: string }
type Attempt = { id: number; passed: boolean; checks: Check[]; recipientRole: string; nameOnId: string;
  idType: string; idLast4: string; verifiedBy: string; verifiedAt: string | null }
type Report = { id: number; reason: string; details: string; reportedBy: string; reportedAt: string | null;
  status: 'Open' | 'Resolved'; resolution: string | null; resolvedBy: string | null }
type Info = { requesterName: string; registeredId: { idType: string; idLast4: string } | null;
  acceptedId: { documentId: number; idType: string; idLast4: string; nameOnId: string; idExpiry: string | null; hasPhoto: boolean } | null;
  acceptedIds: { name: string; expires: boolean; philsys: boolean }[]; philsysResults: string[];
  checks: Attempt[]; fraudReports: Report[]; releaseUnlockedBy: number | null }

const ROLES = ['Requester', 'Authorized representative', 'Parent or guardian'] as const
const FRAUD_REASONS = ['ID does not match the request', 'Suspected fake or altered ID', 'Person does not match the ID photo',
  'Representative without valid authorization', 'Other suspicious behavior']
const field = 'mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3 text-[15px]'

export default function RecipientVerification({ requestId, onUnlockedChange }:
  { requestId: number; onUnlockedChange: (unlocked: boolean) => void }) {
  const { toast } = useFeedback()
  const [info, setInfo] = useState<Info | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ role: 'Requester', nameOnId: '', idType: '', idNumber: '', idExpiry: '',
    philsysResult: '', authorizationLetter: false, requesterIdNumber: '' })
  const [fraud, setFraud] = useState({ open: false, reason: '', details: '' })

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/verification`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setError(data.error || 'Verification details could not be loaded.'); return }
      setInfo(data); setError('')
    } catch { setError('Unable to reach the parish system.') }
  }, [requestId])
  useEffect(() => { void load() }, [load])
  // Pre-fill from the ID Staff already accepted; only the number must be typed from the card.
  const accepted = info?.acceptedId
  useEffect(() => {
    if (!accepted) return
    setForm(f => f.idType || f.nameOnId ? f : { ...f, idType: accepted.idType, nameOnId: accepted.nameOnId, idExpiry: accepted.idExpiry || '' })
  }, [accepted])
  const openReport = info?.fraudReports.find(r => r.status === 'Open')
  useEffect(() => { onUnlockedChange(Boolean(info?.releaseUnlockedBy) && !openReport) }, [info, openReport, onUnlockedChange])

  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>
  if (!info) return <p role="status" className="text-sm text-slate-600">Loading ID verification…</p>

  const chosen = info.acceptedIds.find(i => i.name === form.idType)
  const guardian = form.role === 'Parent or guardian'
  // Anyone collecting for the requester shows a document and the requester's ID number.
  const representative = guardian || form.role === 'Authorized representative'
  const latest = info.checks[0]
  const set = (patch: Partial<typeof form>) => setForm(f => ({ ...f, ...patch }))

  async function verify() {
    setBusy(true)
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/verify-recipient`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientRole: form.role, nameOnId: form.nameOnId, idType: form.idType,
          idNumber: form.idNumber, idExpiry: chosen?.expires ? form.idExpiry || null : null,
          philsysResult: chosen?.philsys ? form.philsysResult || null : null,
          authorizationLetter: representative && form.authorizationLetter,
          requesterIdNumber: representative ? form.requesterIdNumber : undefined }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'The ID could not be checked.'); return }
      if (data.passed) toast.success('ID verified. You can record the pickup.')
      else toast.warning('The ID did not pass. Do not release the certificate.')
      set({ idNumber: '', requesterIdNumber: '' })
      await load()
    } catch { toast.error('Unable to reach the parish system.') } finally { setBusy(false) }
  }

  async function report() {
    setBusy(true)
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/fraud-report`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: fraud.reason, details: fraud.details }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'The report could not be saved.'); return }
      toast.success('Report saved. Release is blocked and the Main Administrator will follow up.')
      setFraud({ open: false, reason: '', details: '' })
      await load()
    } catch { toast.error('Unable to reach the parish system.') } finally { setBusy(false) }
  }

  return (
    <section aria-label="Verify recipient" className="space-y-3 rounded-lg border border-slate-300 p-4">
      <h4 className="text-base font-semibold text-slate-900">1. Verify the recipient&apos;s government ID</h4>
      <p className="text-[15px] text-slate-800">
        Requester: <b>{info.requesterName}</b>.{' '}
        {info.registeredId
          ? <>Registered ID: <b>{info.registeredId.idType}</b> ending <b>{info.registeredId.idLast4}</b>.</>
          : <>No ID was registered with this request (a walk-in, or requested before 23 Dec 2026); the requester must collect in person.</>}
      </p>

      {info.acceptedId && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[15px] text-slate-800">
          <p><b>How to check:</b> ask for the card, compare the face with the person, and type the number printed on it.
            The ID type, name and expiry below come from the ID that staff already accepted.</p>
          {info.acceptedId.hasPhoto && <a className="mt-2 inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 font-semibold"
            href={`/api/backend/api/id-documents/${info.acceptedId.documentId}/photo?purpose=pickup`} target="_blank" rel="noopener noreferrer">
            Open the uploaded ID photo to compare (recorded)</a>}
        </div>
      )}

      {openReport && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-[15px] text-red-900">
          <b>Release blocked: suspected fraud reported.</b> {openReport.reason}. {openReport.details}
          <span className="block text-sm">Reported by {openReport.reportedBy}, {formatFullDate(openReport.reportedAt)}. The Main Administrator must resolve it.</span>
        </div>
      )}

      {!openReport && <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[15px] text-slate-800">Who is collecting
          <select className={field} value={form.role} onChange={e => {
            // Name and ID come from the accepted ID only when the requester collects in person.
            const own = e.target.value === 'Requester' && accepted
            set({ role: e.target.value, authorizationLetter: false, requesterIdNumber: '', idNumber: '', philsysResult: '',
              nameOnId: own ? accepted.nameOnId : '', idType: own ? accepted.idType : '', idExpiry: own ? accepted.idExpiry || '' : '' })
          }}>
            {ROLES.map(r => <option key={r}>{r}</option>)}
          </select>
        </label>
        <label className="text-[15px] text-slate-800">Name exactly as printed on the ID
          <input className={field} maxLength={150} autoComplete="off" value={form.nameOnId} onChange={e => set({ nameOnId: e.target.value })} />
        </label>
        <label className="text-[15px] text-slate-800">ID presented
          <select className={field} value={form.idType} onChange={e => set({ idType: e.target.value, philsysResult: '', idExpiry: '' })}>
            <option value="">Choose the ID</option>
            {info.acceptedIds.map(i => <option key={i.name}>{i.name}</option>)}
          </select>
        </label>
        <label className="text-[15px] text-slate-800">ID number (type it from the card)
          <input className={field} maxLength={40} autoComplete="off" value={form.idNumber} onChange={e => set({ idNumber: e.target.value })} />
        </label>
        {chosen?.expires && <label className="text-[15px] text-slate-800">Expiry date on the ID
          <input type="date" className={field} value={form.idExpiry} onChange={e => set({ idExpiry: e.target.value })} />
        </label>}
        {chosen?.philsys && <div className="text-[15px] text-slate-800 sm:col-span-2">
          <p>Scan the QR code on the back of the card at{' '}
            <a className="font-semibold underline" href="https://verify.philsys.gov.ph" target="_blank" rel="noopener noreferrer">PhilSys Check (PSA)</a>.
            Confirm the name and birthdate shown match the card, then choose the result:</p>
          <select className={field} value={form.philsysResult} onChange={e => set({ philsysResult: e.target.value })}>
            <option value="">Choose the PhilSys Check result</option>
            {info.philsysResults.map(r => <option key={r}>{r}</option>)}
          </select>
        </div>}
        {representative && <>
          <label className="flex min-h-11 items-center gap-3 text-[15px] text-slate-800 sm:col-span-2">
            <input type="checkbox" className="h-5 w-5" checked={form.authorizationLetter} onChange={e => set({ authorizationLetter: e.target.checked })} />
            {guardian ? 'I saw a birth certificate or guardianship document (attach it as proof of pickup)'
              : 'I received the requester\u2019s signed authorization letter (attach it as proof of pickup)'}
          </label>
          <label className="text-[15px] text-slate-800 sm:col-span-2">Requester&apos;s ID number (from the copy or letter)
            <input className={field} maxLength={40} autoComplete="off" value={form.requesterIdNumber} onChange={e => set({ requesterIdNumber: e.target.value })} />
          </label>
        </>}
        <div className="sm:col-span-2">
          <button type="button" className="portal-secondary-btn min-h-11 px-4" disabled={busy || !form.idType || !form.nameOnId || !form.idNumber}
            onClick={() => void verify()}>{busy ? 'Checking…' : 'Verify ID'}</button>
        </div>
      </div>}

      {latest && (
        <div aria-live="polite" className={`rounded-lg border p-3 text-[15px] ${latest.passed ? 'border-emerald-300 bg-emerald-50' : 'border-red-300 bg-red-50'}`}>
          <p className="font-semibold">{latest.passed ? 'Passed' : 'Did not pass'}: {latest.idType} ending {latest.idLast4}, checked by {latest.verifiedBy}, {formatFullDate(latest.verifiedAt)}</p>
          <ul className="mt-1 space-y-0.5">
            {latest.checks.map(c => <li key={c.check}>{c.ok ? '✓' : '✗'} <b>{c.check}:</b> {c.detail}</li>)}
          </ul>
          {latest.passed && !info.releaseUnlockedBy && <p className="mt-1 text-sm">This check is older than 30 minutes. Verify again before release.</p>}
        </div>
      )}
      {info.checks.length > 1 && <details className="text-sm text-slate-700">
        <summary>Earlier checks for this request ({info.checks.length - 1})</summary>
        <ul className="mt-1">{info.checks.slice(1).map(a => <li key={a.id}>
          {a.passed ? 'Passed' : 'Failed'}: {a.idType} ending {a.idLast4} ({a.recipientRole.toLowerCase()}), {a.verifiedBy}, {formatFullDate(a.verifiedAt)}
        </li>)}</ul>
      </details>}

      {!openReport && (fraud.open ? (
        <div className="space-y-2 rounded-lg border border-red-200 p-3">
          <label className="block text-[15px] text-slate-800">What happened
            <select className={field} value={fraud.reason} onChange={e => setFraud(f => ({ ...f, reason: e.target.value }))}>
              <option value="">Choose a reason</option>
              {FRAUD_REASONS.map(r => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label className="block text-[15px] text-slate-800">Details (what was presented, what did not match, description of the person)
            <textarea className={field + ' py-2'} rows={3} maxLength={1000} value={fraud.details}
              onChange={e => setFraud(f => ({ ...f, details: e.target.value }))} />
          </label>
          <div className="flex gap-2">
            <button type="button" className="min-h-11 rounded-lg bg-red-700 px-4 text-[15px] font-semibold text-white disabled:opacity-60"
              disabled={busy || !fraud.reason || fraud.details.trim().length < 10} onClick={() => void report()}>Submit report and block release</button>
            <button type="button" className="min-h-11 rounded-lg border px-4 text-[15px]" onClick={() => setFraud({ open: false, reason: '', details: '' })}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="min-h-11 rounded-lg border border-red-300 px-4 text-[15px] font-semibold text-red-800"
          onClick={() => setFraud(f => ({ ...f, open: true }))}>Report suspected fraud</button>
      ))}
    </section>
  )
}
