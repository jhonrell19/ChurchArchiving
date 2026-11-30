'use client'
import { useState } from 'react'
import { useFeedback } from '@/components/ui/FeedbackProvider'

const TYPES = [
  { value: 'baptismal', label: 'Baptismal certificate' },
  { value: 'confirmation', label: 'Confirmation certificate' },
  { value: 'marriage', label: 'Marriage certificate' },
] as const
const RELATIONSHIPS = ['Self', 'Child', 'Parent', 'Spouse', 'Sibling', 'Grandchild',
  'Authorized representative', 'Other relative'] as const

type Kind = typeof TYPES[number]['value']
const EMPTY = {
  sacramentType: 'baptismal' as Kind, requesterName: '', contactNumber: '', requesterEmail: '',
  relationship: 'Self', personName: '', spouse1Name: '', spouse2Name: '',
  recordDateHint: '', fatherName: '', motherName: '',
}

const input = 'mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3 text-[15px]'
const label = 'block text-[15px] text-slate-800'

/**
 * Church Staff record a certificate request for someone at the office counter.
 * No online account is needed. The request then follows the same archive
 * match, payment, preview and paper release steps as online requests.
 */
export default function WalkInRequestForm({ onCreated }: { onCreated: (id: number) => void }) {
  const { toast } = useFeedback()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const set = (patch: Partial<typeof EMPTY>) => setForm(current => ({ ...current, ...patch }))
  const marriage = form.sacramentType === 'marriage'

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/backend/api/requests/walk-in', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || data.message || 'The walk-in request was not saved.')
        return
      }
      const id = Number(data.request?.id)
      toast.success(`Walk-in request IFI-REQ-${String(id).padStart(4, '0')} recorded. Search the archive next.`)
      setForm(EMPTY)
      setOpen(false)
      onCreated(id)
    } catch {
      toast.error('The walk-in request was not saved. Check the connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="portal-primary-btn mb-4 min-h-11 text-[15px]">
        Record walk-in request
      </button>
    )
  }

  return (
    <form onSubmit={submit} className="mb-4 space-y-5 rounded-xl border border-slate-200 bg-white p-5"
      aria-labelledby="walk-in-title">
      <div>
        <h3 id="walk-in-title" className="text-lg font-semibold text-slate-900">Walk-in request</h3>
        <p className="mt-1 text-[15px] text-slate-700">
          For someone at the parish office. No online account is needed. This does not create a new church record.
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-slate-900">Person asking</legend>
        <label className={label}>Full name
          <input required className={input} value={form.requesterName} maxLength={150}
            onChange={e => set({ requesterName: e.target.value })} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>Mobile number (optional)
            <input className={input} inputMode="tel" placeholder="09171234567" value={form.contactNumber}
              onChange={e => set({ contactNumber: e.target.value })} />
          </label>
          <label className={label}>Email (optional)
            <input className={input} type="email" value={form.requesterEmail}
              onChange={e => set({ requesterEmail: e.target.value })} />
          </label>
        </div>
        <label className={label}>Relationship to the person on the record
          <select className={input} value={form.relationship} onChange={e => set({ relationship: e.target.value })}>
            {RELATIONSHIPS.map(option => <option key={option}>{option}</option>)}
          </select>
        </label>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-slate-900">Certificate</legend>
        <label className={label}>Type
          <select className={input} value={form.sacramentType}
            onChange={e => set({ sacramentType: e.target.value as Kind })}>
            {TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}
          </select>
        </label>
        {marriage ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={label}>Spouse 1 full name
              <input required className={input} value={form.spouse1Name} maxLength={150}
                onChange={e => set({ spouse1Name: e.target.value })} />
            </label>
            <label className={label}>Spouse 2 full name
              <input required className={input} value={form.spouse2Name} maxLength={150}
                onChange={e => set({ spouse2Name: e.target.value })} />
            </label>
          </div>
        ) : (
          <>
            <label className={label}>Full name on the church record
              <input required className={input} value={form.personName} maxLength={150}
                onChange={e => set({ personName: e.target.value })} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={label}>Father&apos;s full name (if known)
                <input className={input} value={form.fatherName} maxLength={150}
                  onChange={e => set({ fatherName: e.target.value })} />
              </label>
              <label className={label}>Mother&apos;s maiden name (if known)
                <input className={input} value={form.motherName} maxLength={150}
                  onChange={e => set({ motherName: e.target.value })} />
              </label>
            </div>
          </>
        )}
        <label className={label}>Approximate date (year, or year and month, is enough)
          <input className={input} placeholder="1990 or 1990-03" value={form.recordDateHint} maxLength={10}
            onChange={e => set({ recordDateHint: e.target.value })} />
        </label>
      </fieldset>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="portal-primary-btn min-h-11 text-[15px]">
          {busy ? 'Saving…' : 'Save walk-in request'}
        </button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}
          className="min-h-11 rounded-lg border border-slate-300 px-4 text-[15px] text-slate-800">
          Cancel
        </button>
      </div>
    </form>
  )
}
