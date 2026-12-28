'use client'

import { formatFullDate, formatFullDay } from '@/lib/fullDate'
import { useFeedback } from '@/components/ui/FeedbackProvider'
import RequestDetails from '@/components/RequestDetails'
import RequestTracking, { type RequestWorkflowStep } from '@/components/RequestTracking'
import { isConfirmedCertificatePayment, isTestCertificatePayment } from '@/lib/certificatePayment'
import NotificationOutboxControl from './NotificationOutboxControl'
import CashReceiptPanel from './CashReceiptPanel'
import QrphReviewPanel, { type QrphClaim } from './QrphReviewPanel'
import TestPaymentReconciliationPanel from './TestPaymentReconciliationPanel'
import WalkInRequestForm from './WalkInRequestForm'
import RecipientVerification from './RecipientVerification'
import StaffIdReview from './StaffIdReview'
import ReleaseRecordSummary, {
  EMPTY_RELEASE_FORM, type ReleaseForm, PICKUP_PROOF_MAX_MB,
} from './ReleaseRecordSummary'

import { useEffect, useRef, useState } from 'react'
import { CERT_ICONS } from '../data/ui'
import PickupQueue from './PickupQueue'
import RequestSidePanel from './RequestSidePanel'
import Pager from '@/components/Pager'

type ReqStatus = 'Active' | 'Finished' | 'Pending' | 'Approved' | 'Rejected' | 'Ready' | 'Released' | 'Cancelled'

type ArchiveDocument = {
  id: number
  personName: string
  sacramentType: string
  parish: string | null
  priest: string | null
  dateOfRecord: string | null
  certificateNumber: string | null
  documentType: string | null
  filename: string | null
  filepath: string
  bookNumber?: string | null
  pageNumber?: string | null
}

type CertificateRequest = {
  id: number
  identity?:Record<string,string|boolean>
  history?: {status:string;at:string}[]
  requesterUserId: number | null
  requesterName: string
  channel?: 'online' | 'walk_in' | 'imported'
  requesterEmail: string
  contactNumber: string
  motherFullName: string | null
  fatherFullName: string | null
  sacramentType: string
  personName: string
  purpose: string
  recordDateHint: string | null
  recordDetails: string | null
  isUrgent: boolean
  baseFee: number
  urgentFee: number
  totalFee: number
  amountDue?: number
  paymentStatus: string
  paymentMethod: string | null
  qrphClaim?: QrphClaim | null
  paymentReference: string | null
  paidAt: string | null
  status: string
  remarks: string | null
  matchedDocumentId: number | null
  matchedDocument: ArchiveDocument | null
  draftFile: string | null
  generatedFile: string | null
  createdAt: string | null
  updatedAt: string | null
}

type Props = {
  readOnly?: boolean
}

// Two tabs: work still open, and finished transactions (same groups as the API).
const ACTIVE_FILTERS: ReqStatus[] = ['Active', 'Pending', 'Approved', 'Ready']
const FINISHED_FILTERS: ReqStatus[] = ['Finished', 'Released', 'Rejected', 'Cancelled']
const FILTER_LABELS: Partial<Record<ReqStatus, string>> = {
  Active: 'All active', Finished: 'All finished', Ready: 'Pickup queue (ready)', Released: 'Picked up',
}

const toDisplayType = (type: string) => {
  switch (type) {
    case 'baptismal':
      return 'Baptismal'
    case 'confirmation':
      return 'Confirmation'
    case 'marriage':
      return 'Marriage'
    default:
      return type
  }
}

const getRequestIcon = (type: string) =>
  CERT_ICONS[toDisplayType(type)] || CERT_ICONS[type] || 'ti-file-certificate'

const LOOKUP_TEXT: Record<string, string> = {
  found: 'Find My Record found one likely archive record.',
  multiple: 'Find My Record found more than one possible record. Verify carefully.',
  none: 'Find My Record found no match. The parishioner asked Staff to search manually.',
  unavailable: 'The automatic archive search was unavailable when this was submitted.',
}

/** Staff-only hint from the server-side archive search. Never proof of identity. */
function LookupSuggestion({ item, busy, onAccept, onReject }: {
  item: { identity?: Record<string, string | boolean>; matchedDocumentId?: number | null }
  busy: boolean; onAccept: () => void; onReject: () => void
}) {
  const outcome = String(item.identity?.lookupOutcome || '')
  if (!outcome) return null
  const suggested = String(item.identity?.suggestedDocumentId || '')
  const rejected = item.identity?.suggestionDecision === 'rejected'
  const open = suggested && !rejected && !item.matchedDocumentId
  return (
    <div className="mb-3 rounded-lg border border-slate-300 bg-slate-50 p-3 text-[15px] text-slate-900">
      <p>{LOOKUP_TEXT[outcome] ?? 'Automatic archive search result recorded.'}
        {suggested && !rejected && <> Suggested: archive record #{suggested} (confidence {String(item.identity?.lookupConfidence || '?')}).</>}
        {rejected && <> The suggested record was rejected by Staff.</>}
      </p>
      {open && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={onAccept} className="portal-primary-btn min-h-11">Use suggested record</button>
          <button type="button" disabled={busy} onClick={onReject}
            className="min-h-11 rounded-lg border border-slate-400 px-4 text-slate-900">Reject suggestion</button>
        </div>
      )}
    </div>
  )
}

const formatPeso = (amount: number | null | undefined) =>
  `₱${Number(amount || 0).toLocaleString('en-PH')}`

const backendFileUrl = (filepath: string) => {
  const normalized = filepath.replace(/\\/g, '/')
  const encoded = normalized
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')

  return `/api/backend/files/${encoded}`
}

const releaseFileName = (filepath: string | null) => {
  if (!filepath) return 'No final document uploaded'
  const normalized = filepath.replace(/\\/g, '/')
  return normalized.split('/').pop() || 'Release document'
}

/** "Picked up December 21, 2026" from the recorded status changes. */
function finishedLabel(item: CertificateRequest) {
  const label = item.status === 'Released' ? 'Picked up' : item.status
  const at = item.history?.filter(event => event.status === item.status).at(-1)?.at
  return at ? `${label} ${formatFullDay(at)}` : label
}

export default function RequestsPage({ readOnly = false }: Props) {
  const { toast, confirmAction } = useFeedback()
  const [requests, setRequests] = useState<CertificateRequest[]>([])
  const [filter, setFilter] = useState<ReqStatus>('Active')
  const [activeStep, setActiveStep] = useState<{ requestId: number; step: RequestWorkflowStep } | null>(null)
  const [expandedRequestId, setExpandedRequestId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [searchingId, setSearchingId] = useState<number | null>(null)
  const [searchTerms, setSearchTerms] = useState<Record<number, string>>({})
  const [searchResults, setSearchResults] = useState<Record<number, ArchiveDocument[]>>({})
  const [releaseFiles, setReleaseFiles] = useState<Record<number, File | null>>({})
  // Who physically receives the signed, dry-sealed certificate at the counter.
  const [releaseForms, setReleaseForms] = useState<Record<number, ReleaseForm>>({})
  const releaseForm = (id: number): ReleaseForm => releaseForms[id] ?? EMPTY_RELEASE_FORM
  // Requests whose uploaded ID was accepted (or that need none, e.g. older requests).
  const [idAccepted, setIdAccepted] = useState<Record<number, boolean>>({})
  // Requests whose recipient passed the server-side ID check (Verify recipient).
  const [idUnlocked, setIdUnlocked] = useState<Record<number, boolean>>({})
  const setReleaseField = (id: number, patch: Partial<ReleaseForm>) =>
    setReleaseForms(current => ({ ...current, [id]: { ...(current[id] ?? EMPTY_RELEASE_FORM), ...patch } }))

  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [pages, setPages] = useState(1)
  const [total, setTotal] = useState<number | undefined>(undefined)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [loadError, setLoadError] = useState(false)
  const [queueKey, setQueueKey] = useState(0)
  const serial = useRef(0)
  // Ask PayPal about a payment whose return page never finished; Flask verifies before marking Paid.
  const checkPayPal = async (id: number) => {
    try {
      const res = await fetch(`/api/backend/api/requests/${id}/paypal-check`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || 'PayPal could not be checked.'); return }
      if (data.paymentStatus === 'Paid') toast.success('PayPal confirmed the payment. The request is now Paid.')
      else if (data.expired) toast.info('The PayPal checkout expired without payment. The parishioner can pay again.')
      else toast.info('PayPal has not received this payment yet. The parishioner has not finished paying.')
      await loadRequests()
    } catch {
      toast.error('Unable to reach the parish system.')
    }
  }

  const loadRequests = async () => {
    const revision = ++serial.current
    setLoadError(false)
    try {
      setLoading(true)
      const priority = 'all'
      const res = await fetch(`/api/backend/api/requests?priority=${priority}&page=${page}&status=${encodeURIComponent(filter)}&q=${encodeURIComponent(query)}`, {
        cache: 'no-store',
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to load requests')
      }

      if (revision !== serial.current) return
      setPage(data.page)
      setPages(data.pages)
      setTotal(typeof data.total === 'number' ? data.total : undefined)
      setCounts(data.counts)
      setRequests(Array.isArray(data.requests) ? data.requests : [])
      setQueueKey(k => k + 1)
    } catch (err) {
      if (revision !== serial.current) return
      setLoadError(true)
      console.warn('Load requests error:', err)
      // Keep what staff already see; the alert offers "Try again".
      setRequests(current => current)
    } finally {
      if (revision === serial.current) setLoading(false)
    }
  }

  useEffect(() => {
    queueMicrotask(() => void loadRequests())
    return () => { serial.current++ }
  }, [page, filter, query])

  const searchArchive = async (item: CertificateRequest) => {
    const query = (searchTerms[item.id] ?? item.personName).trim()

    if (!query) {
      toast.warning('Enter a name to search for.')
      return
    }

    try {
      setSearchingId(item.id)
      const categories = [item.sacramentType]
      const results = await Promise.all(categories.map(async category => {
        const res = await fetch(
          `/api/backend/api/archive/documents/${encodeURIComponent(category)}?q=${encodeURIComponent(query)}`,
          { cache: 'no-store' }
        )
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || data.message || 'Unable to search the archive.')
        return Array.isArray(data.documents) ? (data.documents as ArchiveDocument[]) : []
      }))
      const unique = new Map<number, ArchiveDocument>()
      for (const record of results.flat()) unique.set(record.id, record)
      setSearchResults(prev => ({
        ...prev,
        [item.id]: Array.from(unique.values()),
      }))
    } catch (error) {
      console.warn('Archive search error:', error)
      toast.error('Unable to search the archive right now.')
    } finally {
      setSearchingId(null)
    }
  }

  // Find My Record suggestion: Staff accept (select-record, audited) or reject (audited).
  const decideSuggestion = async (item: CertificateRequest, accept: boolean) => {
    const suggested = Number(item.identity?.suggestedDocumentId)
    if (!suggested) return
    const confirmed = await confirmAction(accept
      ? `Use archive record #${suggested}, suggested by Find My Record, as the source record? Open it and check the names, parents and date before approving.`
      : `Reject the suggested archive record #${suggested}? You can then search the archive manually.`)
    if (!confirmed) return
    try {
      setBusyId(item.id)
      const res = accept
        ? await fetch(`/api/backend/api/requests/${item.id}/select-record`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentId: suggested }) })
        : await fetch(`/api/backend/api/requests/${item.id}/lookup-suggestion`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'reject' }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || data.message || 'The suggestion could not be updated.'); return }
      await loadRequests()
      if (accept) setActiveStep({ requestId: item.id, step: 'verify' })
    } catch {
      toast.error('The suggestion could not be updated right now.')
    } finally {
      setBusyId(null)
    }
  }

  const selectSourceRecord = async (item: CertificateRequest, document: ArchiveDocument) => {
    const confirmed = await confirmAction(
      `Use ${document.personName} (${document.certificateNumber || `Archive #${document.id}`}) as the verified source record for this request?`
    )

    if (!confirmed) return

    try {
      setBusyId(item.id)
      const res = await fetch(`/api/backend/api/requests/${item.id}/select-record`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentId: document.id }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        toast.error(data.error || data.message || 'Unable to select this archive record.')
        return
      }

      setSearchResults(prev => ({ ...prev, [item.id]: [] }))
      await loadRequests()
      setActiveStep({ requestId: item.id, step: 'verify' })
    } catch (error) {
      console.warn('Select source record error:', error)
      toast.error('Unable to select this archive record right now.')
    } finally {
      setBusyId(null)
    }
  }

  const updateStatus = async (
    item: CertificateRequest,
    status: 'Approved' | 'Rejected' | 'Ready' | 'Released'
  ) => {
    if (status === 'Approved' && !item.matchedDocumentId) {
      toast.warning('Find and select the matching archive record before approving this request.')
      return
    }

    if (status === 'Released') {
      if (item.status !== 'Ready') {
        toast.warning('Mark the certificate ready for pickup first.')
        return
      }
      if (isTestCertificatePayment(item.paymentMethod)) {
        toast.warning('This was a test transaction; no real payment was received. Reconcile payment through the parish office before releasing.')
        return
      }
      if (!isConfirmedCertificatePayment(item.paymentStatus, item.paymentMethod)) {
        toast.warning('A verified live payment or official cash receipt is required before release.')
        return
      }
      const form = releaseForm(item.id)
      if (!idUnlocked[item.id]) {
        toast.warning("Verify the recipient's government ID first (step 1).")
        return
      }
      if (!form.proof) {
        toast.warning("Upload a photo or scan of the signed claim slip or the recipient's ID first.")
        return
      }
      if (form.proof.size > PICKUP_PROOF_MAX_MB * 1024 * 1024) {
        toast.warning(`Proof of pickup must be ${PICKUP_PROOF_MAX_MB} MB or smaller.`)
        return
      }
    }

    const remarks =
      status === 'Approved'
        ? 'The archive record has been verified. The parish is preparing your stamped certificate.'
        : status === 'Rejected'
          ? 'Your request has been rejected. Please contact the parish office for more information.'
          : status === 'Ready'
            ? undefined
            : 'You picked up your stamped certificate at the parish office.'

    try {
      setBusyId(item.id)
      let init: RequestInit
      if (status === 'Released') {
        // Pickup is sent with the proof-of-pickup file in one request.
        const form = releaseForm(item.id)
        const body = new FormData()
        body.append('status', status)
        if (remarks) body.append('remarks', remarks)
        body.append('releasedToName', form.name.trim())
        body.append('releasedToRelationship', form.relationship)
        body.append('idChecked', form.idChecked ? 'true' : 'false')
        if (form.proof) body.append('proof', form.proof)
        init = { method: 'PATCH', body }
      } else {
        init = { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, remarks }) }
      }
      const res = await fetch(`/api/backend/api/requests/${item.id}/status`, init)
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        toast.error(data.error || data.message || 'Failed to update request status.')
        return
      }

      if (status === 'Released' || status === 'Rejected') {
        // Done: the request leaves the Active tab, so close its panel and say where it went.
        setExpandedRequestId(null)
        setActiveStep(null)
        toast.success(status === 'Released'
          ? 'Pickup recorded. The request is now in the Finished tab.'
          : 'Request rejected. It is now in the Finished tab.')
      }
      await loadRequests()
      if (status === 'Approved') setActiveStep({ requestId: item.id, step: 'prepare' })
      if (status === 'Ready') setActiveStep({ requestId: item.id, step: 'release' })
    } catch (err) {
      console.warn('Update status error:', err)
      toast.error('Unable to update this request right now.')
    } finally {
      setBusyId(null)
    }
  }

  const uploadReleaseDocument = async (item: CertificateRequest) => {
    const file = releaseFiles[item.id]

    if (!item.matchedDocumentId) {
      toast.warning('Select the verified archive source record first.')
      return
    }

    if (item.status !== 'Approved' && item.status !== 'Ready') {
      toast.warning('Approve the request before uploading the final release document.')
      return
    }

    if (!file) {
      toast.warning('Choose the final certificate/document file first.')
      return
    }

    const formData = new FormData()
    if (item.identity) {
      const reviewed = await confirmAction(item.identity.unredacted
        ? 'Have you reviewed the ID or authorization document and confirmed that this requester may receive the unredacted copy?'
        : 'Have you checked the final file and redacted private information for this copy?')
      if (!reviewed) return
      formData.append('reviewed_copy', item.identity.unredacted ? 'unredacted' : 'redacted')
    }
    formData.append('file', file)

    try {
      setBusyId(item.id)
      const res = await fetch(`/api/backend/api/requests/${item.id}/release-document`, {
        method: 'POST',
        body: formData,
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        toast.error(data.error || data.message || 'Unable to upload the final document.')
        return
      }

      setReleaseFiles(prev => ({ ...prev, [item.id]: null }))
      await loadRequests()
      setActiveStep({ requestId: item.id, step: 'release' })
    } catch (error) {
      console.warn('Release document upload error:', error)
      toast.error('Unable to upload the final document right now.')
    } finally {
      setBusyId(null)
    }
  }

  const generateReleaseDocument = async (item: CertificateRequest) => {
    if (!item.matchedDocumentId) {
      toast.warning('Select the verified archive source record first.')
      return
    }

    if (item.status !== 'Approved' && item.status !== 'Ready') {
      toast.warning('Approve the request before generating the final release document.')
      return
    }

    const confirmed = await confirmAction(
      'Generate an official-form draft from the verified archive record? The draft is not released to the parishioner. Staff must review it, complete required signatures/legal fields, and upload the reviewed final document.'
    )
    if (!confirmed) return

    try {
      setBusyId(item.id)
      const res = await fetch(`/api/backend/api/requests/${item.id}/generate-document`, {
        method: 'POST',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || data.message || 'Unable to generate the release document.')
        return
      }
      await loadRequests()
    } catch (error) {
      console.warn('Generate release document error:', error)
      toast.error('Unable to generate the release document right now.')
    } finally {
      setBusyId(null)
    }
  }

  const finishedTab = FINISHED_FILTERS.includes(filter)
  const tabFilters = finishedTab ? FINISHED_FILTERS : ACTIVE_FILTERS
  const countFor = (status: ReqStatus) => {
    const group = status === 'Active' ? ACTIVE_FILTERS : status === 'Finished' ? FINISHED_FILTERS : [status]
    return group.reduce((sum, name) => sum + (counts[name] || 0), 0)
  }
  const chooseFilter = (next: ReqStatus) => {
    if (next === filter) return
    setPage(1)
    setFilter(next)
    setRequests([]) // never show one tab's requests under the other
    setActiveStep(null)
    setExpandedRequestId(null)
  }

  const title = 'Requests'

  const description = 'Find the correct archive record, verify it, then prepare the final document for release.'

  return (
    <div>
      <div className="mb-6">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="font-display text-navy-mid text-xl font-semibold">{title}</h2>
        </div>
        <p className="font-body text-slate-500 text-[14px] mt-1">{readOnly ? "Review certificate requests and verify requester information." : description}</p>
      </div>

      <PickupQueue refreshKey={queueKey} onOpen={id => {
        setPage(1); setQuery(''); setFilter('Ready' as ReqStatus)
        setExpandedRequestId(id); setActiveStep({ requestId: id, step: 'release' })
        window.setTimeout(() => document.getElementById('request-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 600)
      }} />
      {!readOnly && (
        <WalkInRequestForm onCreated={id => { if (finishedTab) chooseFilter('Active'); else void loadRequests(); setExpandedRequestId(id) }} />
      )}
      {!readOnly && (
        <details className="mb-4 rounded-lg border border-slate-200 bg-white px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">Notification management</summary>
          <div className="pt-3"><NotificationOutboxControl /></div>
        </details>
      )}
      <form className="request-search" onSubmit={event => {
        event.preventDefault()
        setPage(1)
        setQuery(String(new FormData(event.currentTarget).get('q') || '').trim())
      }}>
        <label>Search by requester, parent, or name on record
          <input name="q" type="search" maxLength={150} />
        </label><button>Search requests</button>
      </form>

      <div role="group" aria-label="Show active or finished requests" className="mb-3 grid grid-cols-2 gap-2 sm:flex">
        {(['Active', 'Finished'] as const).map(tab => {
          const selected = finishedTab === (tab === 'Finished')
          return (
            <button key={tab} type="button" aria-pressed={selected} onClick={() => { if (!selected) chooseFilter(tab) }}
              className={`min-h-11 rounded-lg border px-5 text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${selected
                ? 'border-wine bg-wine text-white' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>
              {tab} ({countFor(tab)})
            </button>
          )
        })}
      </div>

      {/* Keep status selection visible while scrolling long certificate queues. */}
      <div className="sticky top-16 z-20 mb-4 flex flex-wrap items-end justify-between gap-3 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur-sm">
        <label htmlFor="staff-request-status-filter" className="flex min-w-48 flex-col gap-1 text-sm font-semibold text-slate-800">
          Filter certificate requests
          <select
            id="staff-request-status-filter"
            aria-label="Filter certificate requests by status"
            value={filter}
            onChange={event => chooseFilter(event.target.value as ReqStatus)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            {tabFilters.map(status => (
              <option key={status} value={status}>
                {FILTER_LABELS[status] || status} ({countFor(status)})
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadRequests()}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
        >
          <i aria-hidden="true" className="ti ti-refresh mr-2" />Refresh requests
        </button>
      </div>
      {loadError && <p role="alert">Could not load requests. <button onClick={loadRequests}>Try again</button></p>}
      <div id="staff-request-list" className="space-y-3 scroll-mt-20">
        {/* Only the first load shows a placeholder. Later refreshes (after each step)
            update the list in place, so the open request panel stays open and smooth. */}
        {loading && requests.length === 0 ? (
          <EmptyCard icon="ti-loader-2 animate-spin" title="Loading requests..." />
        ) : requests.length === 0 ? (
          <EmptyCard icon="ti-inbox" title={query ? `No ${finishedTab ? 'finished' : 'active'} requests match your search. Check the other tab.`
            : finishedTab ? 'No finished requests yet' : 'No active requests'} />
        ) : (
          requests.map(item => {
            const isBusy = busyId === item.id
            const isSearching = searchingId === item.id
            const results = searchResults[item.id] || []
            // Only sacramental categories have configured official PDF templates.
            const canAutoGenerate = ['baptismal', 'confirmation', 'marriage'].includes(item.sacramentType)
            const canRelease =
              item.status === 'Ready' &&
              isConfirmedCertificatePayment(item.paymentStatus, item.paymentMethod)

            return (
              <div
                key={item.id}
                id={'request-' + item.id}
                className={`bg-white rounded-xl overflow-hidden border shadow-sm scroll-mt-24 ${
                  'border-slate-200'
                }`}
              >
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                  onClick={() => {
                    // Open the request in the side panel with the step that is due now already open.
                    const due: RequestWorkflowStep | null = item.status === 'Pending' ? 'verify'
                      : item.status === 'Approved' ? 'prepare' : item.status === 'Ready' ? 'release' : null
                    setSearchTerms(prev => ({ ...prev, [item.id]: prev[item.id] ?? item.personName }))
                    setExpandedRequestId(item.id)
                    setActiveStep(due ? { requestId: item.id, step: due } : null)
                  }}
                  aria-haspopup="dialog"
                  aria-expanded={expandedRequestId === item.id}
                  aria-label={`Open request from ${item.requesterName || 'unknown requester'}, IFI-REQ-${String(item.id).padStart(4, '0')}`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-10 h-10 rounded-lg border flex items-center justify-center flex-shrink-0 ${
                        'bg-amber-50 border-amber-200'
                      }`}
                    >
                      <i
                        className={`ti ${getRequestIcon(item.sacramentType)} ${
                          'text-gold'
                        } text-[17px]`}
                      />
                    </span>

                    <span className="min-w-0">
                      <span className="flex items-center gap-2 flex-wrap">
                        <span className="font-display text-navy-mid text-base font-semibold">
                          {item.requesterName || 'Requester unavailable'}
                        </span>
                        <span className="font-display text-xs tracking-wider text-slate-500">
                          IFI-REQ-{item.id.toString().padStart(4, '0')}
                        </span>
                        {item.channel === 'walk_in' && (
                          <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                            Walk-in
                          </span>
                        )}
                        {item.qrphClaim?.status === 'submitted' && (
                          <span className="rounded-full border border-violet-300 bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800">
                            QR Ph payment to check
                          </span>
                        )}
                      </span>
                      <span className="block font-body text-slate-500 text-sm mt-0.5">
                        {toDisplayType(item.sacramentType)}
                        {item.createdAt ? ` · Submitted ${formatFullDay(item.createdAt)}` : ''}
                        {finishedTab && ` · ${finishedLabel(item)}`}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-sm font-semibold text-slate-700">
                    <span className="hidden sm:inline">Open request</span>
                    <i aria-hidden="true" className="ti ti-chevron-right text-xl" />
                  </span>
                </button>

                {expandedRequestId === item.id && (
                <RequestSidePanel
                  title={item.requesterName || 'Requester unavailable'}
                  subtitle={`IFI-REQ-${String(item.id).padStart(4, '0')} · ${toDisplayType(item.sacramentType)} · ${item.status}`}
                  onClose={() => { setExpandedRequestId(null); setActiveStep(null); void loadRequests() }}
                >
                <div id={`staff-request-content-${item.id}`} className="space-y-4">
                  {/* Opening the requester row reveals both information tables and the four workflow buttons together. */}
                  <section
                    id={`staff-request-details-${item.id}`}
                    aria-label="Account information and Requested information"
                    className={`rounded-xl border bg-white p-4 sm:p-5 ${activeStep?.requestId === item.id && activeStep.step === 'submitted'
                      ? 'border-blue-400 ring-2 ring-blue-200'
                      : 'border-slate-200'}`}
                  >
                    <RequestDetails office={!readOnly} request={item} documentType={toDisplayType(item.sacramentType)} />
                  </section>
                  {/* Workflow actions stay collapsed until their colored tile is selected. */}
                    <RequestTracking
                      request={item}
                      selectedStep={activeStep?.requestId === item.id ? activeStep.step : null}
                      onStepSelect={step => {
                        setSearchTerms(prev => ({ ...prev, [item.id]: prev[item.id] ?? item.personName }))
                        setActiveStep(prev =>
                          prev?.requestId === item.id && prev.step === step ? null : { requestId: item.id, step }
                        )
                      }}
                    />
                    {activeStep?.requestId === item.id && activeStep.step !== 'submitted' && (
                      <section
                        id={`staff-workflow-panel-${item.id}`}
                        aria-label={`Open workflow step: ${activeStep.step}`}
                        className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-sm"
                      >
                        {activeStep.step === 'verify' && (
                          <div className="space-y-4">
                            <h3 className="text-lg font-semibold text-slate-900">Step 2 — Staff verification</h3>
                            {item.status !== 'Pending' && item.matchedDocument && (
                              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
                                Matching archive: <strong>{item.matchedDocument.personName}</strong>
                                <a href={backendFileUrl(item.matchedDocument.filepath)} target="_blank" rel="noopener noreferrer" className="ml-3 underline">Preview source record</a>
                              </div>
                            )}
                            {!readOnly && item.status === 'Pending' ? (
                              <>
                                <p className="text-sm text-slate-700">Find and verify the matching church record before approving. If you need the request details, click Step 1.</p>
                                <div className="space-y-4">

                      {item.matchedDocument ? (
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 mb-3">
                          <div className="flex items-start justify-between gap-3 flex-wrap">
                            <div>
                              <p className="font-display text-sm text-emerald-800 font-semibold">
                                ✓ Verified source record
                              </p>
                              <p className="font-body text-base text-navy-mid mt-1 font-semibold">
                                {item.matchedDocument.personName}
                              </p>
                              <p className="font-body text-sm text-slate-600 mt-1">
                                {item.matchedDocument.certificateNumber || `Archive #${item.matchedDocument.id}`}
                                {item.matchedDocument.dateOfRecord ? ` · ${item.matchedDocument.dateOfRecord}` : ''}
                              </p>
                            </div>
                            <a
                              href={backendFileUrl(item.matchedDocument.filepath)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-display text-xs tracking-wider bg-white text-emerald-700 border border-emerald-200 px-3 py-2 rounded-lg"
                            >
                              Preview Source
                            </a>
                          </div>
                        </div>
                      ) : (
                        <p className="font-body text-sm text-slate-600 mb-3">
                          Search is already restricted to {toDisplayType(item.sacramentType)} records.
                        </p>
                      )}

                      <>
                          <LookupSuggestion item={item} busy={busyId === item.id}
                            onAccept={() => void decideSuggestion(item, true)}
                            onReject={() => void decideSuggestion(item, false)} />
                          <div className="flex items-center gap-2 flex-wrap">
                            <input
                              type="text"
                              value={searchTerms[item.id] ?? item.personName}
                              onChange={e =>
                                setSearchTerms(prev => ({ ...prev, [item.id]: e.target.value }))
                              }
                              placeholder="Search name in archive"
                              className="min-w-[240px] flex-1 border border-slate-200 rounded-lg px-3 py-2 font-body text-sm text-navy-mid bg-white focus:outline-none focus:border-gold"
                            />
                            <button
                              type="button"
                              disabled={isSearching}
                              onClick={() => void searchArchive(item)}
                              className="font-display text-xs tracking-wider bg-navy text-white px-4 py-2 rounded-lg disabled:opacity-50"
                            >
                              {isSearching ? 'Searching...' : item.matchedDocument ? 'Change / Search Again' : 'Search Archive'}
                            </button>
                          </div>

                          {results.length > 0 && (
                            <div className="mt-3 grid grid-cols-1 xl:grid-cols-2 gap-3">
                              {results.map(document => (
                                <div key={document.id} className="rounded-lg border border-slate-200 bg-white p-3">
                                  <p className="font-display text-sm text-navy-mid font-semibold">
                                    {document.personName}
                                  </p>
                                  <p className="font-body text-sm text-slate-500 mt-1">
                                    {document.certificateNumber || `Archive #${document.id}`}
                                    {document.dateOfRecord ? ` · ${document.dateOfRecord}` : ''}
                                  </p>
                                  <p className="font-body text-sm text-slate-500 mt-1">
                                    {document.parish || 'No parish listed'}
                                    {document.priest ? ` · ${document.priest}` : ''}
                                  </p>
                                  <div className="flex gap-2 mt-3 flex-wrap">
                                    <a
                                      href={backendFileUrl(document.filepath)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="font-display text-xs tracking-wider border border-slate-200 text-slate-700 px-3 py-1.5 rounded-lg"
                                    >
                                      Preview
                                    </a>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void selectSourceRecord(item, document)}
                                      className="font-display text-xs tracking-wider bg-emerald-600 text-white px-3 py-1.5 rounded-lg disabled:opacity-50"
                                    >
                                      Select Record
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          {searchResults[item.id] && results.length === 0 && !isSearching && (
                            <p className="font-body text-sm text-amber-700 mt-3">
                              No matching archive record found. Try another spelling or add the record to Archives first.
                            </p>
                          )}
                        </>
                                </div>
                                <StaffIdReview requestId={item.id}
                                  onAcceptedChange={ok => setIdAccepted(prev => prev[item.id] === ok ? prev : { ...prev, [item.id]: ok })} />
                                <div className="flex flex-wrap gap-3 border-t border-slate-200 pt-4">
                                  <button type="button" className="portal-primary-btn" disabled={isBusy || !item.matchedDocumentId || !idAccepted[item.id]}
                                    onClick={() => void updateStatus(item, 'Approved')}>Approve verified request</button>
                                  <button type="button" className="portal-secondary-btn" disabled={isBusy}
                                    onClick={() => void updateStatus(item, 'Rejected')}>Reject request</button>
                                </div>
                              </>
                            ) : (
                              <p className="text-sm text-slate-700">
                                {item.status === 'Pending' ? 'Staff must verify the source record.' :
                                  item.status === 'Rejected' ? 'This request was rejected and cannot be processed further.' :
                                  item.status === 'Cancelled' ? 'This request was cancelled.' :
                                  'The verification stage has already been completed.'}
                              </p>
                            )}
                            {!readOnly && item.status === 'Approved' && !isConfirmedCertificatePayment(item.paymentStatus, item.paymentMethod) && (
                              <button type="button" className="portal-secondary-btn" disabled={isBusy}
                                onClick={() => void updateStatus(item, 'Rejected')}>Reject approved unpaid request</button>
                            )}
                          </div>
                        )}

                        {activeStep.step === 'prepare' && (
                          <div className="space-y-4">
                            <h3 className="text-lg font-semibold text-slate-900">Step 3 — Prepare the stamped certificate</h3>
                            {!readOnly && ['Approved', 'Ready'].includes(item.status) ? (
                              <div className="space-y-4">

                      {item.draftFile && (
                        <div className="rounded-lg border border-blue-200 bg-white p-3 mb-3 flex items-center justify-between gap-3 flex-wrap">
                          <div>
                            <p className="font-display text-xs tracking-wider uppercase text-blue-700">
                              Certificate ready to print
                            </p>
                            <p className="font-body text-sm text-navy-mid mt-1">
                              Open, print on the parish template, then sign and stamp it.
                            </p>
                          </div>
                          <a
                            href={backendFileUrl(item.draftFile)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-display text-xs tracking-wider text-blue-700 border border-blue-200 px-3 py-2 rounded-lg"
                          >
                            Open to print
                          </a>
                        </div>
                      )}

                      {item.generatedFile && (
                        <div className="rounded-lg border border-violet-200 bg-white p-3 mb-3 flex items-center justify-between gap-3 flex-wrap">
                          <div>
                            <p className="font-display text-xs tracking-wider uppercase text-violet-700">
                              Final release document
                            </p>
                            <p className="font-body text-sm text-navy-mid mt-1">
                              {releaseFileName(item.generatedFile)}
                            </p>
                          </div>
                          <a
                            href={backendFileUrl(item.generatedFile)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-display text-xs tracking-wider text-violet-700 border border-violet-200 px-3 py-2 rounded-lg"
                          >
                            Preview Final File
                          </a>
                        </div>
                      )}

                      {item.status === 'Approved' || item.status === 'Ready' ? (
                        <div className="space-y-3">
                          <ol className="list-decimal space-y-1 pl-5 text-[15px] text-slate-800">
                            <li>Print the certificate from the official template.</li>
                            <li>Have it signed by the Parish Priest and apply the parish stamp.</li>
                            <li>Mark it ready. The parishioner is notified to pick it up.</li>
                          </ol>
                          <div className="flex items-center gap-2 flex-wrap">
                            {canAutoGenerate && (
                              <button type="button" disabled={isBusy || !item.matchedDocumentId}
                                onClick={() => void generateReleaseDocument(item)}
                                className="min-h-11 rounded-lg bg-blue-600 px-4 text-[15px] font-semibold text-white disabled:opacity-40">
                                <i className="ti ti-printer mr-2" aria-hidden="true" />Prepare certificate to print
                              </button>
                            )}
                            {item.status === 'Approved' ? (
                              <button type="button" disabled={isBusy || !item.matchedDocumentId}
                                onClick={() => void updateStatus(item, 'Ready')}
                                className="min-h-11 rounded-lg bg-emerald-700 px-4 text-[15px] font-semibold text-white disabled:opacity-40">
                                <i className="ti ti-check mr-2" aria-hidden="true" />Stamped copy is ready for pickup
                              </button>
                            ) : (
                              <span className="rounded-lg bg-emerald-50 px-3 py-2 text-[15px] font-semibold text-emerald-800">
                                In the pickup queue. Record the pickup in Step 4.
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <p className="font-body text-sm text-slate-600">
                          {item.status === 'Pending'
                            ? 'Approve the verified request before preparing the final document.'
                            : item.status === 'Released'
                              ? 'This request has already been released.'
                              : 'No final document can be uploaded for this request.'}
                        </p>
                      )}
                              </div>
                            ) : <p className="text-sm text-slate-700">
                              {item.status === 'Released' ? 'The final document has already been released.' : 'Staff must approve a verified request before preparing the final document.'}
                              {item.status === 'Released' && item.generatedFile && (
                                <a href={backendFileUrl(item.generatedFile)} target="_blank" rel="noopener noreferrer"
                                  className="ml-2 font-semibold underline">Review final document</a>
                              )}
                            </p>}
                          </div>
                        )}

                        {activeStep.step === 'release' && (
                          <div className="space-y-4">
                            <h3 className="text-lg font-semibold text-slate-900">Step 4 — Payment and pickup</h3>
                            <RequestTracking request={item} paymentOnly />
                            {!readOnly && (
                              <TestPaymentReconciliationPanel
                                requestId={item.id}
                                status={item.status}
                                paymentStatus={item.paymentStatus}
                                paymentMethod={item.paymentMethod}
                                onSaved={loadRequests}
                              />
                            )}
                            {!readOnly && (
                              <QrphReviewPanel
                                requestId={item.id}
                                status={item.status}
                                paymentStatus={item.paymentStatus}
                                paymentMethod={item.paymentMethod}
                                totalFee={item.totalFee}
                                amountDue={item.amountDue}
                                claim={item.qrphClaim}
                                onSaved={loadRequests}
                              />
                            )}
                            {!readOnly && item.paymentStatus !== 'Paid' && /^PAYPAL_(LIVE|SANDBOX)_PENDING$/.test(item.paymentMethod || '') && (
                              <div role="status" className="rounded-lg border border-slate-200 p-3 text-sm text-slate-800">
                                <p>The parishioner started a PayPal payment that is not confirmed yet.</p>
                                <button type="button" className="portal-secondary-btn mt-2 min-h-11 px-4"
                                  onClick={() => void checkPayPal(item.id)}>Check PayPal payment</button>
                              </div>
                            )}
                            {!readOnly && (
                              <CashReceiptPanel
                                requestId={item.id}
                                status={item.status}
                                paymentStatus={item.paymentStatus}
                                paymentMethod={item.paymentMethod}
                                totalFee={item.totalFee}
                                onSaved={loadRequests}
                              />
                            )}
                            {!readOnly && item.status === 'Ready' && (
                              canRelease ? (
                                <fieldset className="space-y-3 rounded-lg border border-slate-200 p-4">
                                  <legend className="px-1 text-base font-semibold text-slate-900">Hand over the signed, dry-sealed certificate</legend>
                                  <RecipientVerification requestId={item.id}
                                    onUnlockedChange={unlocked => setIdUnlocked(prev => prev[item.id] === unlocked ? prev : { ...prev, [item.id]: unlocked })} />
                                  <h4 className="text-base font-semibold text-slate-900">2. Attach proof and record the pickup</h4>
                                  <label className="block text-[15px] text-slate-800">
                                    Proof of pickup (required)
                                    <input type="file" accept=".jpg,.jpeg,.png,.pdf"
                                      className="mt-1 block w-full rounded-lg border border-slate-300 p-2 text-[15px]"
                                      onChange={event => setReleaseField(item.id, { proof: event.target.files?.[0] ?? null })} />
                                    <span className="mt-1 block text-sm text-slate-600">
                                      Photo or scan of the signed claim slip or the recipient&apos;s ID. JPG, PNG or PDF, up to {PICKUP_PROOF_MAX_MB} MB.
                                    </span>
                                  </label>
                                  <button type="button" className="portal-primary-btn min-h-11" disabled={isBusy || !idUnlocked[item.id]}
                                    onClick={() => void updateStatus(item, 'Released')}>Record pickup</button>
                                  {!idUnlocked[item.id] && <p className="text-sm text-slate-600">Record pickup unlocks after the ID passes verification.</p>}
                                </fieldset>
                              ) : (
                                <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                                  {item.paymentMethod === 'PAYMONGO_TEST_RECONCILED'
                                    ? 'The previous test payment was reconciled. No real money was collected. Record an authorized official cash receipt to allow release.'
                                    : isTestCertificatePayment(item.paymentMethod)
                                      ? 'A simulated payment is recorded, but no real money was received. Do not release this certificate. Reconcile the test payment above before recording actual cash.'
                                      : 'Release requires a verified source record, reviewed final document and confirmed live payment or official cash receipt.'}
                                </p>
                              )
                            )}
                            {item.status === 'Released' && <ReleaseRecordSummary requestId={item.id} />}
                            <section className="border-t border-slate-200 pt-4">
                              <h4 className="text-base font-semibold text-slate-900">Recorded status changes</h4>
                              {item.history?.length ? (
                                <ol className="mt-3 space-y-2 border-l-2 border-slate-200 pl-4 text-sm text-slate-700">
                                  {item.history.map((event, i) => (
                                    <li key={i}>
                                      <strong>{event.status}</strong>
                                      <span className="ml-2">{formatFullDate(event.at)}</span>
                                    </li>
                                  ))}
                                </ol>
                              ) : <p className="mt-2 text-sm text-slate-600">Current status: {item.status}. Earlier transitions were not recorded.</p>}
                            </section>
                          </div>
                        )}
                      </section>
                    )}
                </div>
                </RequestSidePanel>
                )}
              </div>
            )
          })
        )}
      </div>
      <Pager page={page} pages={pages} total={total} disabled={loading} label="Request pages"
        anchorId="staff-request-list" onPage={setPage} />
    </div>
  )
}

function EmptyCard({ icon, title }: { icon: string; title: string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-10 text-center shadow-sm">
      <i className={`ti ${icon} text-slate-300 text-3xl inline-block mb-2`} />
      <p className="font-body text-slate-500 text-base">{title}</p>
    </div>
  )
}
