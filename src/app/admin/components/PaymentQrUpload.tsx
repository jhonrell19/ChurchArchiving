'use client'

import { useState } from 'react'
import { useFeedback } from '@/components/ui/FeedbackProvider'

/** Administrator: upload the parish's QR Ph code (from PayMongo → In-Store QR PH).
 * Parishioners scan it to pay; Staff confirm each payment in the PayMongo dashboard. */
export default function PaymentQrUpload() {
  const { toast } = useFeedback()
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')

  const upload = async () => {
    if (!file) { toast.warning('Choose the QR Ph image first.'); return }
    if (file.size > 2 * 1024 * 1024) { toast.warning('The image must be 2 MB or smaller.'); return }
    setBusy(true)
    try {
      const form = new FormData()
      form.append('qr', file)
      const response = await fetch('/api/backend/api/payment-qr', { method: 'POST', body: form })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || result?.ok !== true) {
        toast.error(result?.error || 'The QR code could not be uploaded.')
        return
      }
      setFile(null)
      setState('loading')
      setVersion(v => v + 1)
      toast.success('Parish QR Ph code saved. Parishioners can now pay with it.')
    } catch {
      toast.error('Upload status is uncertain. Refresh this page to check the current QR code.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 text-sm text-slate-800">
      <p>
        Download your QR code from PayMongo (<strong>In-Store QR PH</strong>) and upload it here.
        Parishioners scan it with GCash, Maya or a bank app; Staff then confirm each payment by its
        reference number in the PayMongo dashboard.
      </p>
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex h-40 w-40 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-2">
          {state === 'missing' && <span className="text-center text-xs text-slate-600">No QR code uploaded yet</span>}
          {/* eslint-disable-next-line @next/next/no-img-element -- private, no-store image from the authenticated proxy */}
          <img key={version} src={`/api/backend/api/payment-qr?v=${version}`} alt="Current parish QR Ph code"
            onLoad={() => setState('ready')} onError={() => setState('missing')}
            className={`max-h-full max-w-full ${state === 'ready' ? '' : 'hidden'}`} />
        </div>
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 font-medium">
            QR Ph image (PNG, JPEG or WebP, up to 2 MB)
            <input type="file" accept="image/png,image/jpeg,image/webp"
              onChange={event => setFile(event.target.files?.[0] || null)}
              className="text-sm" />
          </label>
          <button type="button" disabled={busy || !file} onClick={() => void upload()}
            className="min-h-11 rounded-lg bg-emerald-800 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {busy ? 'Uploading…' : state === 'ready' ? 'Replace QR code' : 'Upload QR code'}
          </button>
        </div>
      </div>
    </div>
  )
}
