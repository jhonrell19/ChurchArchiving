'use client'
// Parishioner ID upload: take or choose a photo, the system reads the details,
// the parishioner checks them. The photo is shown only to Staff (blurred until
// they reveal it, and every reveal is logged) and deleted 7 days after the
// request is released or rejected.
import { useEffect, useState } from 'react'
import { PICKUP_ID_TYPES, normalizeIdNumber } from '@/lib/pickupIds'

export type IdUploadValue = {
  file: File | null; idType: string; idNumber: string; nameOnId: string; idExpiry: string; consent: boolean
}
export const EMPTY_ID_UPLOAD: IdUploadValue = { file: null, idType: '', idNumber: '', nameOnId: '', idExpiry: '', consent: false }
// IDs that print an expiry date (same list as the server).
const EXPIRING = new Set(['Philippine Passport', "Driver's License (LTO)", 'PRC ID', 'Postal ID', 'PWD ID'])
export const ID_PHOTO_MAX_MB = 8

/** Returns a message for the first missing or invalid value, or '' when ready. */
export function idUploadProblem(v: IdUploadValue): string {
  if (!v.file) return 'Add a photo of the front of your government ID.'
  if (v.file.size > ID_PHOTO_MAX_MB * 1024 * 1024) return `The ID photo must be ${ID_PHOTO_MAX_MB} MB or smaller.`
  if (!v.idType) return 'Choose your ID type.'
  if (!normalizeIdNumber(v.idNumber)) return 'Enter the ID number exactly as printed (4 to 30 letters or digits).'
  if (v.nameOnId.trim().length < 2) return 'Enter your name exactly as printed on the ID.'
  if (EXPIRING.has(v.idType) && !v.idExpiry) return 'Enter the expiry date printed on the ID.'
  if (!v.consent) return 'Agree to the ID privacy notice.'
  return ''
}

/** Upload the confirmed ID for a request. */
export async function uploadIdDocument(requestId: number, v: IdUploadValue): Promise<string> {
  const body = new FormData()
  if (v.file) body.append('file', v.file)
  body.append('idType', v.idType)
  body.append('idNumber', normalizeIdNumber(v.idNumber))
  body.append('nameOnId', v.nameOnId.trim())
  if (v.idExpiry) body.append('idExpiry', v.idExpiry)
  body.append('consent', v.consent ? 'true' : 'false')
  try {
    const res = await fetch(`/api/backend/api/requests/${requestId}/id-document`, { method: 'POST', body })
    const data = await res.json().catch(() => ({}))
    return res.ok ? '' : (data.error || 'Your ID could not be uploaded.')
  } catch {
    return 'Unable to reach the parish system.'
  }
}

const field = 'mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-900'

export default function IdUpload({ value, onChange }: { value: IdUploadValue; onChange: (v: IdUploadValue) => void }) {
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState('')
  const [candidates, setCandidates] = useState<string[]>([])
  const [preview, setPreview] = useState('')
  useEffect(() => {
    if (!value.file) { setPreview(''); return }
    const url = URL.createObjectURL(value.file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [value.file])
  const set = (patch: Partial<IdUploadValue>) => onChange({ ...value, ...patch })

  async function choose(file: File | null) {
    setCandidates([]); setNote('')
    onChange({ ...value, file })
    if (!file) return
    setReading(true)
    try {
      const body = new FormData()
      body.append('file', file)
      const res = await fetch('/api/backend/api/id-read', { method: 'POST', body })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setNote(data.error || 'The photo could not be read. Fill in the details yourself.'); return }
      const numbers: string[] = Array.isArray(data.numberCandidates) ? data.numberCandidates : []
      setCandidates(numbers)
      onChange({ ...value, file,
        idType: data.idType || value.idType,
        idNumber: numbers[0] || value.idNumber,
        nameOnId: data.nameOnId || value.nameOnId,
        idExpiry: data.idExpiry || value.idExpiry })
      setNote(['We filled in what we could read. Check every detail against your ID.', ...(data.warnings || [])].join(' '))
    } catch {
      setNote('The photo could not be read. Fill in the details yourself.')
    } finally { setReading(false) }
  }

  return (
    <div className="space-y-3">
      <label className="block text-[15px] text-slate-800">Photo of the front of your ID
        <input type="file" accept="image/jpeg,image/png" capture="environment" className={field + ' py-2'}
          onChange={e => void choose(e.target.files?.[0] ?? null)} />
        <span className="mt-1 block text-[14px] text-slate-700">Lay the ID flat in good light, fill the frame, no glare. JPG or PNG, up to {ID_PHOTO_MAX_MB} MB.</span>
      </label>
      {preview && (
        // eslint-disable-next-line @next/next/no-img-element -- local preview of the user's own file
        <img src={preview} alt="Your ID photo" className="max-h-48 rounded-lg border border-slate-300 object-contain" />
      )}
      <p aria-live="polite" className="text-[14px] text-slate-700">{reading ? 'Reading your ID…' : note}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[15px] text-slate-800">ID type
          <select className={field} value={value.idType} onChange={e => set({ idType: e.target.value, idExpiry: EXPIRING.has(e.target.value) ? value.idExpiry : '' })}>
            <option value="">Choose your ID</option>
            {PICKUP_ID_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="text-[15px] text-slate-800">ID number
          <input className={field} value={value.idNumber} maxLength={40} autoComplete="off" onChange={e => set({ idNumber: e.target.value })} />
          {candidates.length > 1 && <span className="mt-1 flex flex-wrap gap-2 text-[14px]">Other numbers found:
            {candidates.slice(1).map(c => <button key={c} type="button" className="underline" onClick={() => set({ idNumber: c })}>{c}</button>)}
          </span>}
        </label>
        <label className="text-[15px] text-slate-800">Name exactly as printed on the ID
          <input className={field} value={value.nameOnId} maxLength={150} autoComplete="name" onChange={e => set({ nameOnId: e.target.value })} />
        </label>
        {EXPIRING.has(value.idType) && <label className="text-[15px] text-slate-800">Expiry date on the ID
          <input type="date" className={field} value={value.idExpiry} onChange={e => set({ idExpiry: e.target.value })} />
        </label>}
      </div>
      <label className="flex items-start gap-3 text-[14px] text-slate-800">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={value.consent} onChange={e => set({ consent: e.target.checked })} />
        <span>I agree that parish staff may view this ID to verify my request. It is shown blurred until staff open it,
          every view is recorded, and the photo is deleted 7 days after my request is released or rejected. Only the
          ID type, last 4 characters and my name are kept as a record.</span>
      </label>
    </div>
  )
}
