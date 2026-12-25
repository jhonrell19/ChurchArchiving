'use client'
// Shows the parishioner where their ID stands for one request, and lets them
// upload it (again) when it is missing or was not accepted.
import { useCallback, useEffect, useState } from 'react'
import IdUpload, { EMPTY_ID_UPLOAD, idUploadProblem, uploadIdDocument, type IdUploadValue } from './IdUpload'

type Doc = { id: number; idType: string; idLast4: string; reviewStatus: 'Pending' | 'Accepted' | 'Rejected'; reviewReason: string | null }

export default function RequestIdStatus({ requestId, status }: { requestId: number; status: string }) {
  const [state, setState] = useState<{ required: boolean; documents: Doc[] } | null>(null)
  const [value, setValue] = useState<IdUploadValue>(EMPTY_ID_UPLOAD)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const closed = status === 'Released' || status === 'Rejected'

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/id-document`, { cache: 'no-store' })
      if (res.ok) setState(await res.json())
    } catch { /* the rest of the request card still works */ }
  }, [requestId])
  useEffect(() => { if (!closed) void load() }, [load, closed])

  if (closed || !state) return null
  const latest = state.documents[0]
  if (!latest && !state.required) return null

  async function send() {
    const problem = idUploadProblem(value)
    if (problem) { setMessage(problem); return }
    setBusy(true)
    const error = await uploadIdDocument(requestId, value)
    setBusy(false)
    if (error) { setMessage(error); return }
    setValue(EMPTY_ID_UPLOAD); setMessage('ID uploaded. Parish staff will review it.')
    await load()
  }

  if (latest?.reviewStatus === 'Accepted') {
    return <p className="mt-2 text-[15px] text-emerald-800">✓ ID accepted: {latest.idType} ending {latest.idLast4}. Bring it at pickup.</p>
  }
  if (latest?.reviewStatus === 'Pending') {
    return <p className="mt-2 text-[15px] text-slate-700">Your ID ({latest.idType} ending {latest.idLast4}) is waiting for staff review.</p>
  }
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <p className="text-[15px] font-semibold text-amber-950">
        {latest ? `Your ID was not accepted: ${latest.reviewReason || 'see the parish office'}. Please upload a valid ID.`
                : 'Upload your government ID so the parish can process this request.'}
      </p>
      <IdUpload value={value} onChange={setValue} />
      <button type="button" disabled={busy} onClick={() => void send()}
        className="min-h-11 rounded-lg bg-navy px-5 text-[15px] font-semibold text-white disabled:opacity-60">
        {busy ? 'Uploading…' : 'Upload ID'}
      </button>
      {message && <p role="status" className="text-[15px]">{message}</p>}
    </div>
  )
}
