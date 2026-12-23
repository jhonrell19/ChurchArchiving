'use client'

import { useState } from 'react'
import { isConfirmedCertificatePayment, isTestCertificatePayment } from '@/lib/certificatePayment'
import OfficialReceiptDialog from '@/components/OfficialReceipt'

/**
 * The request API is the sole source of truth. This component derives milestones
 * from persisted request status; it does NOT invent historical transition dates,
 * SMS deliveries, or a physical collection event.
 */
export type RequestWorkflowStep = 'submitted' | 'verify' | 'prepare' | 'release'

export type TrackingRequest = {
  id: number
  status: string
  paymentStatus: string
  paymentMethod?: string | null
  paymentReference?: string | null
  paidAt?: string | null
  totalFee?: number | null
  amountDue?: number | null
  demoChargeActive?: boolean
  qrphClaim?: { amount: number; status: string } | null
  createdAt?: string | null
  updatedAt?: string | null
  generatedFile?: string | null
  matchedDocumentId?: number | null
  remarks?: string | null
  requesterName?: string | null
  sacramentType?: string | null
  personName?: string | null
  pickupQueueNumber?: number | null
}

const formatPhp = (amount?: number | null) =>
  '₱' + Number(amount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const formatManilaTime = (value?: string | null): string | null => {
  if (!value) return null
  // Flask stores UTC-naive timestamps; interpreting them as browser-local would
  // show different results on the staff and parishioner devices.
  const raw = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + 'Z'
  const date = new Date(raw)
  if (!Number.isFinite(date.getTime())) return null
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', weekday: 'long',
    year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(date) + ' PHT'
}

type TrackStep = { key: RequestWorkflowStep; name: string; short: string; done: boolean; detail: string }

/**
 * Delivery-app style progress: numbered circles joined by a line that fills as
 * the request moves forward. One short label per step keeps it readable for
 * older staff and parishioners; the current step's instruction shows below.
 */
function ProgressTrack({ steps, nextIndex, stopped, stoppedLabel, selectedStep, onStepSelect, requestId }: {
  steps: TrackStep[]; nextIndex: number; stopped: boolean; stoppedLabel: string
  selectedStep?: RequestWorkflowStep | null; onStepSelect?: (step: RequestWorkflowStep) => void; requestId: number
}) {
  const doneCount = steps.filter(step => step.done).length
  const lastDone = Math.max(0, doneCount - 1)
  const fill = steps.length > 1 ? (lastDone / (steps.length - 1)) * 100 : 0
  const current = !stopped && nextIndex >= 0 ? steps[nextIndex] : null
  return (
    <div>
      <ol className="relative grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {/* The line runs between the first and last circle centres. */}
        <div aria-hidden="true" className="absolute top-[1.375rem] h-1.5 -translate-y-1/2 rounded-full bg-slate-200"
          style={{ left: `${50 / steps.length}%`, right: `${50 / steps.length}%` }}>
          <div className={`h-full rounded-full transition-[width] duration-700 ease-out ${stopped ? 'bg-rose-400' : 'bg-[var(--color-wine)]'}`}
            style={{ width: `${fill}%` }} />
        </div>
        {steps.map((step, index) => {
          const isCurrent = !stopped && index === nextIndex
          const isSelected = selectedStep === step.key
          const circle = step.done
            ? 'border-[var(--color-wine)] bg-[var(--color-wine)] text-white'
            : isCurrent ? 'border-[var(--color-wine)] bg-white text-[var(--color-wine)] tracker-current'
              : stopped ? 'border-rose-300 bg-white text-rose-400' : 'border-slate-300 bg-white text-slate-400'
          const content = <>
            <span aria-hidden="true" className={`relative z-10 mx-auto flex size-11 items-center justify-center rounded-full border-[3px] text-base font-bold transition-colors duration-500 ${circle} ${isSelected ? 'ring-4 ring-[var(--color-wine)]/30' : ''}`}>
              {step.done ? '✓' : index + 1}
            </span>
            <span className={`mt-2 block text-center text-sm leading-tight sm:text-base ${step.done || isCurrent ? 'font-semibold text-[var(--color-ink)]' : 'text-slate-500'}`}>
              {step.short}
            </span>
            <span className="sr-only">{step.done ? ' (done)' : isCurrent ? ' (current step)' : ' (not yet)'}</span>
          </>
          return (
            <li key={step.key} className="relative" aria-current={isCurrent ? 'step' : undefined}>
              {onStepSelect
                ? <button type="button" onClick={() => onStepSelect(step.key)} aria-expanded={isSelected}
                    aria-controls={step.key === 'submitted' ? `staff-request-details-${requestId}` : `staff-workflow-panel-${requestId}`}
                    title={step.name} className="block w-full rounded-lg px-1 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                    {content}
                  </button>
                : <div className="px-1 py-1">{content}</div>}
            </li>
          )
        })}
      </ol>
      <p role="status" className={`mt-3 rounded-lg px-3 py-2 text-sm sm:text-base ${stopped ? 'bg-rose-50 text-rose-900' : 'bg-[var(--color-blush)] text-[var(--color-ink)]'}`}>
        {stopped ? stoppedLabel : current ? <><b>Now: {current.name}.</b> {current.detail}</> : <b>Completed: the certificate was picked up.</b>}
      </p>
    </div>
  )
}

export default function RequestTracking({
  request,
  compact = false,
  paymentOnly = false,
  selectedStep = null,
  onStepSelect,
}: {
  request: TrackingRequest
  compact?: boolean
  /** Staff workflow: show payment details only when the Release stage is opened. */
  paymentOnly?: boolean
  /** Staff workflow: make the four colored milestones the actual navigation. */
  selectedStep?: RequestWorkflowStep | null
  onStepSelect?: (step: RequestWorkflowStep) => void
}) {
  const [receiptOpen, setReceiptOpen] = useState(false)
  const status = request.status || 'Pending'
  const stopped = status === 'Rejected' || status === 'Cancelled'
  const approved = ['Approved', 'Ready', 'Released'].includes(status)
  const prepared = ['Ready', 'Released'].includes(status)
  const released = status === 'Released'
  const method = request.paymentMethod || ''
  const isSandbox = isTestCertificatePayment(method)
  const recordedTestPayment = request.paymentStatus === 'Paid' && isSandbox
  const reconciledTest = method === 'PAYMONGO_TEST_RECONCILED' && request.paymentStatus === 'Unpaid'
  const paid = isConfirmedCertificatePayment(request.paymentStatus, method)
  const checkoutPending = (method.startsWith('PAYMONGO_') || method.startsWith('PAYPAL_')) && method.endsWith('_PENDING') && !paid
  const reversed = method === 'CASH_REVERSED' || method === 'QRPH_REVERSED'
  const staff = Boolean(onStepSelect)
  const steps: TrackStep[] = [
    { key: 'submitted', name: 'Request submitted', short: 'Submitted', done: true,
      detail: staff ? 'Open the request details.' : 'Your request reached the parish office.' },
    { key: 'verify', name: 'Staff verification', short: 'Verified', done: approved,
      detail: staff ? 'Find the matching record, then approve or reject.' : 'Staff are checking the parish records.' },
    { key: 'prepare', name: 'Ready for pickup', short: 'Ready', done: prepared,
      detail: staff ? 'Print, sign and stamp the certificate, then mark it ready.' : 'The parish is preparing your stamped certificate.' },
    { key: 'release', name: 'Picked up', short: 'Picked up', done: released,
      detail: staff ? 'Check payment and ID, then record who picked it up.' : 'Pick it up at the parish office with a valid ID.' },
  ]
  const nextIndex = steps.findIndex(step => !step.done)
  const paymentLabel = recordedTestPayment
    ? 'Test payment recorded — no real funds collected'
    : reconciledTest ? 'Previous sandbox payment reconciled — real payment required'
    : paid ? 'Payment confirmed'
    : reversed ? (method === 'QRPH_REVERSED' ? 'QR Ph payment reversed — payment required' : 'Cash receipt reversed — payment required')
      : checkoutPending ? 'Checkout started — awaiting verified payment'
        : 'Payment not yet confirmed'
  const paymentType = method === 'CASH' ? 'Cash recorded by staff'
    : reconciledTest ? 'Old PayMongo sandbox test — excluded from payments'
    : method === 'PAYPAL_SANDBOX' ? 'PayPal sandbox payment, verified automatically (test, no real money)'
    : method === 'PAYPAL_SANDBOX_PENDING' ? 'PayPal sandbox checkout started (test, no real money)'
    : method === 'PAYPAL_LIVE_PENDING' ? 'PayPal checkout started'
    : isSandbox ? 'PayMongo sandbox / demonstration'
      : method === 'PAYMONGO_LIVE' ? 'PayMongo verified online'
      : method === 'QRPH_VERIFIED' ? 'QR Ph transfer confirmed by Staff'
      : method === 'PAYPAL_LIVE' ? 'PayPal payment verified automatically'
        : checkoutPending ? (method.startsWith('PAYPAL_') ? 'PayPal checkout started' : 'PayMongo checkout initiated')
          : reversed ? (method === 'QRPH_REVERSED' ? 'QR Ph payment reversed' : 'Cash receipt reversed')
            : 'No verified payment method yet'
  const nextAction = stopped
    ? status === 'Rejected'
      ? 'This request was declined. Contact the parish office for details or a new request.'
      : 'This request was cancelled. The audit and payment records remain on file.'
    : recordedTestPayment
      ? 'Only a simulated payment is recorded. No real funds were received, so the parish cannot release this certificate. Contact staff to reconcile the request and arrange a verified live payment or official receipt; do not retry payment until they confirm.'
    : released
      ? 'You picked up the stamped certificate at the parish office. Thank you.'
      : status === 'Ready'
        ? paid
          ? ('Your stamped certificate is ready. Pick it up at the parish office and bring a valid ID.' + (request.pickupQueueNumber ? ' Pickup queue no. ' + request.pickupQueueNumber + '.' : ''))
          : ('Your stamped certificate is ready. Pay at the parish office when you pick it up, and bring a valid ID.' + (request.pickupQueueNumber ? ' Pickup queue no. ' + request.pickupQueueNumber + '.' : ''))
        : status === 'Approved'
          ? paid
            ? 'Payment is confirmed. The parish is preparing your stamped certificate.'
            : 'Your request was approved. The parish is preparing your stamped certificate. You may pay online now or at the office when you pick it up.'
          : 'Waiting for parish staff to verify your request and the correct sacramental record.'

  if (onStepSelect) {
    return (
      <nav aria-label={`Certificate workflow for IFI-REQ-${String(request.id).padStart(4, '0')}`}>
        <ProgressTrack steps={steps} nextIndex={nextIndex} stopped={stopped} requestId={request.id}
          stoppedLabel={`Request ${status.toLowerCase()}.`} selectedStep={selectedStep} onStepSelect={onStepSelect} />
        <p className="mt-2 text-sm text-slate-600">Tap a circle to open that step.</p>
      </nav>
    )
  }

  return (
    <section aria-label={`Tracking for request IFI-REQ-${String(request.id).padStart(4, '0')}`}
      className="rounded-xl border border-emerald-200 bg-white p-4 sm:p-5">
      {!paymentOnly && <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">Request &amp; payment tracking</h3>
          <p className="mt-1 text-sm text-slate-600">
            Reference: <span className="font-semibold">IFI-REQ-{String(request.id).padStart(4, '0')}</span>
          </p>
        </div>
        <span className={`rounded-full border px-3 py-1 text-sm font-semibold ${stopped ? 'border-rose-200 bg-rose-50 text-rose-800' : released ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
          {status}
        </span>
      </div>}

      {!paymentOnly && <div className="mt-4">
        <ProgressTrack steps={steps} nextIndex={nextIndex} stopped={stopped} requestId={request.id}
          stoppedLabel={`Request ${status.toLowerCase()}.`} />
      </div>}

      {stopped && !paymentOnly && <div role="status" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
        Request {status.toLowerCase()}. Previous completed stages cannot be reconstructed from the current status alone.
      </div>}

      <div className={`${paymentOnly ? '' : 'mt-4'} grid gap-3 md:grid-cols-2`}>
        <section aria-label="Payment verification" className={`rounded-lg border p-4 ${paid ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
          <h4 className="text-base font-semibold text-slate-900">Payment tracking</h4>
          <p className="mt-1 text-sm font-semibold text-slate-900">{paymentLabel}</p>
          <dl className="mt-2 space-y-1.5 text-sm text-slate-700">
            <div className="flex flex-wrap justify-between gap-x-2"><dt>Certificate fee</dt><dd className="font-semibold">{formatPhp(request.totalFee)}</dd></div>
            {request.qrphClaim?.status === 'confirmed' && Number(request.qrphClaim.amount) !== Number(request.totalFee) && (
              <div className="flex flex-wrap justify-between gap-x-2"><dt>Amount paid (QR Ph demo charge)</dt><dd className="font-semibold">{formatPhp(request.qrphClaim.amount)}</dd></div>
            )}
            {!paid && request.amountDue != null && Number(request.amountDue) < Number(request.totalFee || 0) && (
              <div className="flex flex-wrap justify-between gap-x-2"><dt>To pay now (demo charge)</dt><dd className="font-semibold">{formatPhp(request.amountDue)}</dd></div>
            )}
            <div className="flex flex-wrap justify-between gap-x-2"><dt>Method</dt><dd className="font-medium">{paymentType}</dd></div>
            {request.paymentReference && (
              <div><dt className="font-medium">Payment / checkout reference</dt><dd className="break-all font-mono text-xs">{request.paymentReference}</dd></div>
            )}
            {(paid || recordedTestPayment) && request.paidAt && (
              <div><dt className="font-medium">{recordedTestPayment ? 'Recorded test transaction date' : 'Recorded payment date'}</dt><dd>{formatManilaTime(request.paidAt)}</dd></div>
            )}
          </dl>
          {paid && (
            <button type="button" onClick={() => setReceiptOpen(true)}
              className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border-2 border-emerald-700 bg-white px-4 text-[15px] font-semibold text-emerald-900">
              <i className="ti ti-receipt" aria-hidden="true" />View official receipt
            </button>
          )}
          {receiptOpen && (() => {
            const fee = Number(request.totalFee || 0)
            const claimed = request.qrphClaim?.status === 'confirmed' ? Number(request.qrphClaim.amount) : fee
            const type = (request.sacramentType || 'certificate').toLowerCase()
            const label = type === 'baptismal' ? 'Baptismal' : type === 'confirmation' ? 'Confirmation' : type === 'marriage' ? 'Marriage' : 'Parish'
            const paidOn = request.paidAt ? new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(request.paidAt) ? request.paidAt : request.paidAt + 'Z') : null
            return <OfficialReceiptDialog onClose={() => setReceiptOpen(false)} data={{
              number: String(request.id).padStart(5, '0'),
              date: paidOn ? new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', dateStyle: 'long' }).format(paidOn) : '',
              receivedFrom: request.requesterName || '',
              amount: claimed,
              paymentFor: `${label} Certificate`,
              paymentForLine2: claimed !== fee
                ? `Fee ${formatPhp(fee)} · demo charge · IFI-REQ-${String(request.id).padStart(4, '0')}`
                : `${request.personName ? request.personName + ' · ' : ''}IFI-REQ-${String(request.id).padStart(4, '0')}`
                  // Keep the record honest: PayPal took the small defense demo charge.
                  + (request.demoChargeActive && (request.paymentMethod || '').startsWith('PAYPAL') ? ' · defense demo charge' : ''),
            }} />
          })()}
          {isSandbox && <p className="mt-2 text-sm font-semibold text-amber-900">
            {reconciledTest
              ? 'Earlier test payment was reconciled. No real funds received; actual collection is still required.'
              : 'Sandbox only — not proof of real money received.'}
          </p>}
          {!paid && Number(request.totalFee || 0) === 0 && <p className="mt-2 text-xs text-slate-700">
            No fee configured. Staff must confirm applicable payment or waiver before release.
          </p>}
        </section>
        <section aria-label="Next action" className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <h4 className="text-base font-semibold text-slate-900">What happens next?</h4>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">{nextAction}</p>
          {request.remarks && !compact && (
            <div className="mt-3 border-t border-slate-200 pt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Latest staff remarks</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800">{request.remarks}</p>
            </div>
          )}
        </section>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Submitted: {formatManilaTime(request.createdAt) || 'Date unavailable'}.
        {request.updatedAt ? ` Latest record update: ${formatManilaTime(request.updatedAt)}.` : ''}
        {' '}Only submission, last-update and payment timestamps are available; earlier stage times are not claimed.
      </p>
    </section>
  )
}
