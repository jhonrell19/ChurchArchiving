'use client'
import { useCallback, useEffect, useState } from 'react'
import { isConfirmedCertificatePayment } from '@/lib/certificatePayment'

type QueueItem = {
  id: number
  sacramentType: string
  personName?: string | null
  requesterName?: string | null
  paymentStatus?: string | null
  paymentMethod?: string | null
  totalFee?: number | null
  pickupQueueNumber: number
  readyAt?: string | null
}

const label = (type: string) =>
  ({ baptismal: 'Baptismal', confirmation: 'Confirmation', marriage: 'Marriage' } as Record<string, string>)[type] || type
const code = (id: number) => 'IFI-REQ-' + String(id).padStart(4, '0')
const since = (iso?: string | null) => {
  if (!iso) return ''
  const when = new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(iso) ? iso : iso + 'Z')
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(when)
}

/**
 * Stamped certificates waiting at the parish office, first ready = first served.
 * "Open" jumps to the request so Staff record the pickup in Step 4.
 */
export default function PickupQueue({ refreshKey, onOpen }: { refreshKey: number; onOpen: (id: number) => void }) {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/backend/api/requests/pickup-queue', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Queue unavailable')
      setQueue(Array.isArray(data.queue) ? data.queue : [])
      setState('ready')
    } catch {
      setState('error')
    }
  }, [])

  useEffect(() => { queueMicrotask(() => void load()) }, [load, refreshKey])

  return (
    <section aria-labelledby="pickup-queue-title" className="mb-5 rounded-xl border-2 border-emerald-700/40 bg-emerald-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="pickup-queue-title" className="flex items-center gap-2 text-lg font-semibold text-emerald-950">
          <i className="ti ti-users-group text-[22px]" aria-hidden="true" />
          Pickup Queue
          <span className="rounded-full bg-emerald-800 px-2.5 py-0.5 text-[15px] text-white">{queue.length}</span>
        </h3>
        <button type="button" onClick={() => void load()}
          className="min-h-10 rounded-lg border border-emerald-700 bg-white px-3 text-[15px] font-semibold text-emerald-900">
          <i className="ti ti-refresh mr-1" aria-hidden="true" />Refresh
        </button>
      </div>
      <p className="mt-1 text-[15px] text-emerald-900">Stamped certificates waiting at the parish office. Serve in order, check a valid ID and payment, then record the pickup.</p>

      {state === 'loading' && <p className="mt-3 text-[15px] text-slate-600">Loading the queue…</p>}
      {state === 'error' && <p className="mt-3 text-[15px] text-red-700">The pickup queue could not be loaded. Press Refresh.</p>}
      {state === 'ready' && queue.length === 0 && (
        <p className="mt-3 rounded-lg bg-white p-3 text-[15px] text-slate-700">No one is waiting. Requests appear here after you mark a stamped copy ready for pickup.</p>
      )}
      {queue.length > 0 && (
        <ol className="mt-3 space-y-2">
          {queue.map(item => {
            const paid = isConfirmedCertificatePayment(item.paymentStatus, item.paymentMethod)
            return (
              <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-200 bg-white p-3">
                <span aria-label={'Queue number ' + item.pickupQueueNumber}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-800 text-xl font-bold text-white">
                  {item.pickupQueueNumber}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[16px] font-semibold text-slate-900">
                    {label(item.sacramentType)} certificate{item.personName ? ' – ' + item.personName : ''}
                  </p>
                  <p className="text-[14px] text-slate-600">
                    {code(item.id)}{item.requesterName ? ' · Requested by ' + item.requesterName : ''}{item.readyAt ? ' · Ready since ' + since(item.readyAt) : ''}
                  </p>
                </div>
                <span className={'rounded-full px-3 py-1 text-[14px] font-semibold ' + (paid ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900')}>
                  {paid ? 'Paid' : 'Pay at the office'}
                </span>
                <button type="button" onClick={() => onOpen(item.id)}
                  className="min-h-11 rounded-lg bg-emerald-800 px-4 text-[15px] font-semibold text-white">
                  Open to record pickup
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
