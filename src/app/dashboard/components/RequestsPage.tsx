'use client'

import { formatFullDay } from '@/lib/fullDate'
import { PICKUP_ID_TYPES, normalizeIdNumber } from '@/lib/pickupIds'
import { useFeedback } from '@/components/ui/FeedbackProvider'
import RequestDetails from '@/components/RequestDetails'
import { certificatePaymentLabel, isConfirmedCertificatePayment, isTestCertificatePayment } from '@/lib/certificatePayment'

import identityConfig from '../../../../config/certificate_identity.json'
import { confirmReturnedPayment } from '@/lib/paymentReturn'
import RecordPreviewDialog from '@/components/RecordPreviewDialog'
import CertificateViewDialog from '@/components/CertificateViewDialog'
import QrPayDialog from '@/components/QrPayDialog'
import ApproximateDateInput, { isValidApproximateDate } from '@/components/ApproximateDateInput'
import { digitsOnly, isValidPastCalendarDate, isValidPersonName, philippineToday, sanitizePersonName } from '@/lib/fieldInput'
import { useEffect, useRef, useState } from 'react'
import { REQUEST_ICONS, STATUS_STYLE, inputCls } from '../data/ui'
import Pager from '@/components/Pager'

type UserProfile = {
  id: number
  fullName: string
  email: string
  phoneNumber: string | null
}

type RequestType =
  | 'Baptismal'
  | 'Confirmation'
  | 'Marriage'

type CertificateRequest = {
  id: number
  requesterUserId: number | null
  requesterName: string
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
  pickupQueueNumber?: number | null
  baseFee: number
  urgentFee: number
  totalFee: number
  amountDue?: number
  paymentStatus: string
  paymentMethod: string | null
  paymentReference: string | null
  qrphClaim?: {
    id: number; referenceNumber: string; amount: number
    status: 'submitted' | 'confirmed' | 'rejected' | 'reversed'
    submittedAt: string | null; reviewedAt: string | null; reviewNote: string | null
  } | null
  paidAt: string | null
  status: string
  remarks: string | null
  matchedDocumentId: number | null
  generatedFile: string | null
  createdAt: string | null
  updatedAt: string | null
}

type MeResponseUser = {
  id: number
  fullName?: string | null
  firstName?: string | null
  middleName?: string | null
  surname?: string | null
  email: string
  phoneNumber?: string | null
}

const INITIAL_FEES: Record<RequestType, number> = {
  Baptismal: 0,
  Confirmation: 0,
  Marriage: 0,
}

const REQUEST_TYPES: RequestType[] = [
  'Baptismal',
  'Confirmation',
  'Marriage',
]

const PURPOSE_OPTIONS: Record<RequestType, string[]> = {
  Baptismal: [
    'School Requirements',
    'Employment Requirements',
    'Church Requirements',
    'Personal Record',
    'Government or Legal Requirements',
    'Other (Specify in Notes)',
  ],

  Confirmation: [
    'Church Marriage Requirements',
    'School Requirements',
    'Employment Requirements',
    'Personal Record',
    'Government or Legal Requirements',
    'Other (Specify in Notes)',
  ],

  Marriage: [
    'Civil Registration Requirements',
    'Government or Legal Requirements',
    'Visa or Immigration Requirements',
    'Personal Record',
    'Other (Specify in Notes)',
  ],
}

// Parents identify the person on the church record, not the account holder.
const SACRAMENTAL_TYPES = new Set<RequestType>(['Baptismal', 'Confirmation', 'Marriage'])

const REQUEST_TYPE_ICONS: Record<RequestType, string> = {
  Baptismal: REQUEST_ICONS.Baptismal || 'ti-certificate',
  Confirmation: REQUEST_ICONS.Confirmation || 'ti-shield-check',
  Marriage: REQUEST_ICONS.Marriage || 'ti-rings',
}

const toBackendType = (type: RequestType) => {
  switch (type) {
    case 'Baptismal':
      return 'baptismal'
    case 'Confirmation':
      return 'confirmation'
    case 'Marriage':
      return 'marriage'
  }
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

const getRequestIcon = (type: string) => {
  switch (type) {
    case 'Baptismal':
    case 'baptismal':
      return REQUEST_TYPE_ICONS.Baptismal
    case 'Confirmation':
    case 'confirmation':
      return REQUEST_TYPE_ICONS.Confirmation
    case 'Marriage':
    case 'marriage':
      return REQUEST_TYPE_ICONS.Marriage
    default:
      return 'ti-file-certificate'
  }
}

const getStatusStyle = (status: string) =>
  STATUS_STYLE[status as keyof typeof STATUS_STYLE] ||
  'bg-slate-50 text-slate-600 border-slate-200'

const formatPeso = (amount: number | null | undefined) =>
  `₱${Number(amount || 0).toLocaleString('en-PH')}`

export default function RequestsPage() {
  const { toast, confirmAction } = useFeedback()
  const [paymentNotice,setPaymentNotice] = useState('')
  const [qrPay, setQrPay] = useState<{ id: number; amount: number; fee: number } | null>(null)
  const [manualQrph, setManualQrph] = useState(false)
  const [paypal, setPaypal] = useState<{ available: boolean; mode: 'sandbox' | 'live' | null }>({ available: false, mode: null })
  const [paypalBusyId, setPaypalBusyId] = useState<number | null>(null)
  // View-only copy of a released certificate (watermarked image, no download).
  const [certificateView, setCertificateView] = useState<{ image: string; label: string } | null>(null)
  const [certificateViewBusyId, setCertificateViewBusyId] = useState<number | null>(null)
  const viewReleasedCertificate = async (requestId: number, label: string) => {
    if (certificateViewBusyId !== null) return
    setCertificateViewBusyId(requestId)
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/certificate-view`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || typeof data.image !== 'string' || !data.image.startsWith('data:image/png;base64,')) {
        toast.error(data.error || 'Your certificate could not be shown right now.'); return
      }
      setCertificateView({ image: data.image, label })
    } catch {
      toast.error('Unable to reach the parish system.')
    } finally {
      setCertificateViewBusyId(null)
    }
  }
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const id = params.get('requestId')
    if (!id || !/^\d+$/.test(id)) return
    // PayPal sends the parishioner back here with ?token=<order ID>.
    // Our server captures the order and checks PayPal's answer itself.
    const paypalReturn = params.get('paypal')
    if (paypalReturn) {
      history.replaceState(null, '', location.pathname)
      if (paypalReturn === 'cancelled') { setPaymentNotice('PayPal payment cancelled. You were not charged.'); return }
      const orderId = params.get('token') || ''
      if (paypalReturn !== 'returned' || !/^[A-Z0-9]{10,30}$/.test(orderId)) return
      setPaymentNotice('Confirming your payment with PayPal…')
      void fetch(`/api/backend/api/requests/${id}/paypal-capture`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId }),
      }).then(async res => {
        const data = await res.json().catch(() => ({}))
        if (res.ok && data.paymentStatus === 'Paid') {
          setPaymentNotice(`Payment received for request IFI-REQ-${id.padStart(4, '0')}. PayPal reference: ${data.paymentReference}.`)
        } else if (res.status === 202) {
          setPaymentNotice(data.message || 'PayPal is still processing your payment. Do not pay again; refresh in a few minutes.')
        } else {
          setPaymentNotice((data.error || 'PayPal could not confirm the payment.') + ' Do not pay again; ask the parish office to check request #' + id + '.')
        }
        void loadRequests()
      }).catch(() => setPaymentNotice('Could not reach the server to confirm the PayPal payment. Do not pay again; refresh this page.'))
      return
    }
    if (params.get('checkout')==='cancelled') { setPaymentNotice('Checkout cancelled.'); return }
    if (params.get('checkout')!=='returned') return
    const abort = new AbortController()
    setPaymentNotice('Checking the payment with PayMongo…')
    void confirmReturnedPayment(Number(id), {
      signal: abort.signal,
      onAttempt: (attempt, total) => {
        if (attempt > 1) setPaymentNotice(`Waiting for PayMongo to confirm the payment… (check ${attempt} of ${total}). Please keep this page open.`)
      },
    }).then(outcome => {
      if (outcome.kind === 'aborted' || abort.signal.aborted) return
      if (outcome.kind === 'paid') {
        setPaymentNotice('Payment recorded for request #'+id+'. Check the tracking details to see whether this was a test or live payment.')
        void loadRequests()
      } else if (outcome.kind === 'stopped') {
        setPaymentNotice(outcome.message + ' Do not pay again.')
      } else {
        setPaymentNotice('PayMongo has not confirmed this payment yet. Do not pay again. Wait a few minutes and refresh this page, or ask the parish office to check request #'+id+'.')
      }
    })
    return () => abort.abort()
  }, [])
  const [activeType, setActiveType] = useState<RequestType>('Baptismal')
  const [view, setView] = useState<'form' | 'history'>('history')
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [requestsLoading, setRequestsLoading] = useState(true)
  const [profileLoading, setProfileLoading] = useState(true)
  const [requests, setRequests] = useState<CertificateRequest[]>([])
  const [requestsError, setRequestsError] = useState('')
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [parishFees, setParishFees] = useState(INITIAL_FEES)
  const [pricingReady, setPricingReady] = useState(false)
  const [paymentMode, setPaymentMode] = useState<'test' | 'live' | 'unavailable'>('unavailable')
  const [checkoutConfigured, setCheckoutConfigured] = useState(false)
  const [expiredCheckoutRequestId, setExpiredCheckoutRequestId] = useState<number | null>(null)
  const [verifyingCheckoutId, setVerifyingCheckoutId] = useState<number | null>(null)
  const [paymentNeedsVerificationId, setPaymentNeedsVerificationId] = useState<number | null>(null)
  const [serviceFees, setServiceFees] = useState<Record<string, number>>({})
  useEffect(() => {
    let active = true
    fetch('/api/backend/api/requests/pricing', { cache: 'no-store' })
      .then(async r => { if (!r.ok) throw new Error('pricing unavailable'); return r.json() })
      .then(data => {
        if (!active) return
        const f = data.fees || {}
        setParishFees({
          Baptismal: Number(f.baptismal) || 0,
          Confirmation: Number(f.confirmation) || 0,
          Marriage: Number(f.marriage) || 0,
        })
        setPaymentMode(data.onlinePaymentMode === 'live' ? 'live'
          : data.onlinePaymentMode === 'test' ? 'test' : 'unavailable')
        setCheckoutConfigured(data.onlineCheckoutConfigured === true)
        setManualQrph(data.manualQrphAvailable === true)
        setPaypal({ available: data.paypalAvailable === true,
          mode: data.paypalMode === 'live' ? 'live' : data.paypalMode === 'sandbox' ? 'sandbox' : null })
        setServiceFees(data.serviceFees || {})
        setPricingReady(true)
      })
      .catch(() => { if (active) {
        setPricingReady(false)
        setCheckoutConfigured(false)
        setPaymentMode('unavailable')
      } })
    return () => { active = false }
  }, [])


  const [formData, setFormData] = useState({
    personName: '', motherFullName: '', fatherFullName: '',
    purpose: '',
    notes: '',
    recordDateHint: '',
    recordDetails: '',
    isUrgent: false,
  })

  // The government ID the requester will present at pickup; staff must match it.
  const [pickupIdType, setPickupIdType] = useState('')
  const [pickupIdNumber, setPickupIdNumber] = useState('')
  const isSacrament = SACRAMENTAL_TYPES.has(activeType)
  const needsParentNames = isSacrament && activeType !== 'Marriage'
  const [identity, setIdentity] = useState<Record<string,string>>({})
  const [unredacted,setUnredacted] = useState(false)
  const [proof,setProof] = useState<File|null>(null)
  const [identityMessage,setIdentityMessage] = useState('')
  const specs: {key:string;label:string;kind:string;required:boolean;options?:string[];onlyWhenUnclear?:boolean}[] =
    identityConfig[toBackendType(activeType) as keyof typeof identityConfig] || []
  // Find My Record: the archive is searched on the server before a request is sent.
  type LookupOutcome = 'found' | 'multiple' | 'none' | 'error'
  const [lookup, setLookup] = useState<{ outcome: LookupOutcome | null; key: string }>({ outcome: null, key: '' })
  const [lookingUp, setLookingUp] = useState(false)
  const [recordPreview, setRecordPreview] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const lookupKey = JSON.stringify([activeType, formData.personName.trim(), formData.fatherFullName.trim(),
    formData.motherFullName.trim(), ...specs.filter(f => f.kind !== 'choice').map(f => (identity[f.key] || '').trim())])
  const lookupFresh = lookup.outcome !== null && lookup.key === lookupKey
  const sacramentDateKey = specs.find(f => f.kind === 'approxDate')?.key
  // Once a search was unclear, keep the optional extra fields open while the
  // person types into them (typing makes the earlier result stale).
  const [askMoreFor, setAskMoreFor] = useState<RequestType | null>(null)
  function clearIdentity() {
    setIdentity({}); setProof(null); setUnredacted(false); setIdentityMessage('')
  }

  const [catalog,setCatalog] = useState<Record<string,string[]>>({})
  useEffect(()=>{ fetch("/api/portal-config").then(r=>r.ok?r.json():null).then(d=>{if(d?.purposes)setCatalog(d.purposes)}).catch(()=>{}) },[])
  const purposes = catalog[toBackendType(activeType)] || PURPOSE_OPTIONS[activeType]
  const [claimId,setClaimId] = useState('')
  const [historyPage,setHistoryPage] = useState(1)
  const [historyPages,setHistoryPages] = useState(1)
  const [historyTotal,setHistoryTotal] = useState<number | undefined>(undefined)
  const loadRequests = async () => {
    try {
      setRequestsLoading(true)
      setRequestsError('')

      const res = await fetch('/api/backend/api/requests?page='+historyPage, {
        cache: 'no-store',
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        throw new Error(data.error || 'Failed to load requests')
      }

      setHistoryPage(data.page); setHistoryPages(data.pages)
      setHistoryTotal(typeof data.total === 'number' ? data.total : undefined)
      setRequests(Array.isArray(data.requests) ? data.requests : [])
    } catch (err) {
      setRequestsError(err instanceof Error ? err.message : 'Failed to load requests')
      setRequests([])
    } finally {
      setRequestsLoading(false)
    }
  }

  useEffect(() => { void loadRequests() }, [historyPage])

  // A PayPal payment can be approved while its return page never finishes (tab
  // closed, phone switched apps, signed out). Ask the server to check each such
  // request with PayPal once per visit; it marks Paid only after PayPal confirms.
  const paypalChecked = useRef(new Set<number>())
  useEffect(() => {
    if (new URLSearchParams(location.search).has('paypal')) return
    const waiting = requests.filter(r => r.paymentStatus !== 'Paid' &&
      /^PAYPAL_(LIVE|SANDBOX)_PENDING$/.test(r.paymentMethod || '') &&
      ['Approved', 'Ready'].includes(r.status) && !paypalChecked.current.has(r.id))
    if (!waiting.length) return
    waiting.forEach(r => paypalChecked.current.add(r.id))
    void Promise.all(waiting.map(r => fetch(`/api/backend/api/requests/${r.id}/paypal-check`, { method: 'POST' })
      .then(res => res.json().catch(() => ({}))).catch(() => ({}))))
      .then(results => {
        const paid = results.filter(d => d && d.paymentStatus === 'Paid').length
        if (paid) {
          setPaymentNotice(paid === 1 ? 'Your PayPal payment was confirmed.' : 'Your PayPal payments were confirmed.')
          void loadRequests()
        }
      })
  }, [requests])

  const performRequestAction = async (id: number, action: 'cancel' | 'hide') => {
    const prompt = action === 'cancel'
      ? 'Cancel this pending certificate request? This cannot be undone.'
      : 'Hide this request from your history? Parish staff will retain official and payment records.'
    if (!await confirmAction(prompt)) return
    try {
      const res = await fetch(`/api/backend/api/requests/${id}/${action}`, { method: 'POST' })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload.error || 'Request action failed.')
      await loadRequests()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to update request.')
    }
  }

  const loadProfile = async () => {
    try {
      setProfileLoading(true)

      const res = await fetch('/api/auth/me', {
        cache: 'no-store',
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok || !data.user) {
        throw new Error(data.message || 'Failed to load profile')
      }

      const user = data.user as MeResponseUser

      const computedFullName =
        user.fullName?.trim() ||
        [user.firstName, user.middleName, user.surname]
          .filter(Boolean)
          .join(' ')
          .trim() ||
        user.email

      setProfile({
        id: user.id,
        fullName: computedFullName,
        email: user.email,
        phoneNumber: user.phoneNumber ?? null,
      })
    } catch (error) {
      console.warn('Profile load error:', error)
      setProfile(null)
    } finally {
      setProfileLoading(false)
    }
  }

  useEffect(() => {
    queueMicrotask(() => {
      void loadProfile()
    })
  }, [])

  const handleChange = (name: 'motherFullName' | 'fatherFullName' | 'personName' | 'purpose' | 'notes' | 'recordDateHint' | 'recordDetails', value: string) => {
    setFormData(prev => ({
      ...prev,
      [name]: ['personName', 'motherFullName', 'fatherFullName'].includes(name)
        ? sanitizePersonName(value) : value,
    }))
  }

  const findMyRecord = async () => {
    if (lookingUp) return
    // Ask for everything up front so the preview window only needs "Send".
    const missingField = specs.find(field => field.required && !identity[field.key]?.trim())
    if (missingField) { setIdentityMessage('Enter ' + missingField.label + '.'); return }
    if (!formData.purpose.trim()) { setIdentityMessage('Choose the purpose of the certificate.'); return }
    const date = sacramentDateKey ? (identity[sacramentDateKey] || '').trim() : ''
    const names = activeType === 'Marriage'
      ? [formData.personName, identity.bride || '']
      : [formData.personName, formData.fatherFullName, formData.motherFullName]
    if (!names.every(n => isValidPersonName(n.trim()))) {
      setIdentityMessage(activeType === 'Marriage'
        ? 'Enter the full names of both spouses.'
        : 'Enter the full name on the record, the father’s full name and the mother’s maiden name.')
      return
    }
    if (!isValidApproximateDate(date, philippineToday())) {
      setIdentityMessage('Enter the year, or the month and year, of the sacrament.'); return
    }
    setIdentityMessage('')
    setLookingUp(true)
    const key = lookupKey
    try {
      const res = await fetch('/api/backend/api/requests/archive-lookup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({
          sacramentType: toBackendType(activeType), personName: formData.personName.trim(),
          fatherFullName: formData.fatherFullName.trim(), motherFullName: formData.motherFullName.trim(),
          spouse2Name: (identity.bride || '').trim(), date,
          groomFather: identity.groomFather, groomMother: identity.groomMother,
          brideFather: identity.brideFather, brideMother: identity.brideMother,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setLookup({ outcome: 'error', key })
        setIdentityMessage(data.error || data.message || 'The archive search is unavailable right now.')
        return
      }
      setLookup({ outcome: data.outcome as LookupOutcome, key })
      if (data.outcome === 'multiple') setAskMoreFor(activeType)
      const image = data.outcome === 'found' && typeof data.preview === 'string' ? data.preview : null
      setRecordPreview(image)
      setPreviewOpen(Boolean(image))
    } catch {
      setLookup({ outcome: 'error', key })
      setIdentityMessage('The archive search is unavailable right now. Check your connection.')
    } finally {
      setLookingUp(false)
    }
  }

  const handleSubmit = async (askStaff = false) => {
    if (loading) return
    if (!pickupIdType || !normalizeIdNumber(pickupIdNumber)) {
      setIdentityMessage('Choose the government ID you will bring at pickup and enter its number.')
      toast.warning('Choose the government ID you will bring at pickup and enter its number.')
      return
    }
    if (isSacrament && !lookupFresh) {
      toast.warning('Select “Find My Record” first so we can search the church archives.')
      return
    }
    if (isSacrament && lookup.outcome === 'none' && !askStaff) {
      toast.warning('No matching record was found. Correct the details and search again, or ask the parish staff to search.')
      return
    }
    if (!profile) {
      toast.warning('Your account information is still loading. Please try again.')
      return
    }

    if (isSacrament) {
      const missing = specs.find(field => field.required && !identity[field.key]?.trim())
      if (missing) { setIdentityMessage('Enter ' + missing.label + '.'); return }
      for (const field of specs) {
        const input = (identity[field.key] || '').trim()
        if (!input) continue
        if (field.kind === 'name' && !isValidPersonName(input)) {
          setIdentityMessage('Enter a valid name for ' + field.label + '.'); return
        }
        if (field.kind === 'approxDate' && !isValidApproximateDate(input, philippineToday())) {
          setIdentityMessage('Enter the year, month and year, or exact date for ' + field.label + '.'); return
        }
        if ((field.kind === 'date' || field.kind === 'yearDate') && !isValidPastCalendarDate(input)) {
          setIdentityMessage('Select a valid past date for ' + field.label + '.'); return
        }
        if (['page', 'line'].includes(field.key) && !/^\d+$/.test(input)) {
          setIdentityMessage('Use numbers only for ' + field.label + '.'); return
        }
      }
      if (unredacted && (!proof || proof.size > 3*1024*1024)) {
        setIdentityMessage('Attach a PDF, JPG or PNG up to 3 MB for an unredacted copy.'); return
      }
    }
    if (needsParentNames) {
      for (const name of [formData.motherFullName, formData.fatherFullName]) {
        const value = name.trim()
        if (!isValidPersonName(value)) {
          setIdentityMessage('Enter valid full names for both parents.')
          toast.warning('Enter both parents’ full names of the person on the record using letters, spaces, periods, hyphens or apostrophes.')
          return
        }
      }
    }
    if (!isValidPersonName(formData.personName)) {
      setIdentityMessage('Enter the full name on the record.')
      toast.warning('Please enter the name on record.')
      return
    }

    if (formData.recordDateHint && !isValidPastCalendarDate(formData.recordDateHint)) {
      toast.warning('Choose a valid past date from the calendar.')
      return
    }

    if (!formData.purpose.trim()) {
  toast.warning('Please select a request purpose.')
  return
}

if (
  !purposes.includes(formData.purpose)
) {
  toast.warning('Please select a valid purpose for this document.')
  return
}

if (
  formData.purpose === 'Other (Specify in Notes)' &&
  !formData.notes.trim()
) {
  toast.warning('Please specify your purpose in the Notes field.')
  return
}
    try {
      setLoading(true)

      let proofBase64: string | undefined
      if (isSacrament && unredacted && proof) {
        proofBase64 = await new Promise<string>((resolve,reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(new Error('Cannot read proof file'))
          reader.readAsDataURL(proof)
        })
      }
      const res = await fetch('/api/backend/api/requests', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identity: isSacrament ? {...identity,unredacted} : undefined,
          proofBase64,
          sacramentType: toBackendType(activeType),
          personName: formData.personName.trim(),
          motherFullName: needsParentNames ? formData.motherFullName.trim() : undefined,
          fatherFullName: needsParentNames ? formData.fatherFullName.trim() : undefined,
          claimId: claimId ? Number(claimId) : undefined,
          purpose: formData.notes.trim()
            ? `${formData.purpose.trim()} | Notes: ${formData.notes.trim()}`
            : formData.purpose.trim(),
          isUrgent: false,
          recordDateHint: formData.recordDateHint.trim(),
          recordDetails: '',
          pickupIdType,
          pickupIdNumber: normalizeIdNumber(pickupIdNumber),
        }),
      })

      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        setIdentityMessage(data.error || 'Request submission failed.')
        toast.error(data.error || 'Request submission failed.')
        return
      }

      clearIdentity()
      setPickupIdType(''); setPickupIdNumber('')
      setSuccessMsg(`${activeType} request submitted successfully.`)

      setFormData({
        personName: '', motherFullName: '', fatherFullName: '',
        purpose: '',
        notes: '',
        recordDateHint: '',
        recordDetails: '',
        isUrgent: false,
      })

      setRecordPreview(null)
      setPreviewOpen(false)
      await loadRequests()
      setView('history')

      window.setTimeout(() => setSuccessMsg(null), 6000)
    } catch (err) {
      console.warn('Submit request error:', err)
      toast.error('Cannot submit request right now. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const payMongoCheckout = async (
    requestId: number,
    expectedMode: 'test' | 'live',
    replaceExpired = false
  ) => {
    // New or active sessions open the PayMongo page directly, just as the
    // original payment button did. Only replacing an expired provider session
    // requires a second confirmation because that creates a new checkout ID.
    if (replaceExpired && !(await confirmAction(
      `PayMongo confirmed the earlier ${expectedMode.toUpperCase()} checkout expired. Start a NEW ${expectedMode === 'test' ? 'TEST checkout (NO real money)' : 'LIVE checkout'} for the SAME certificate request? The old reference remains in the audit history.`
    ))) return
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/paymongo-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedMode, replaceExpired }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (data.expired === true && !replaceExpired) {
          setExpiredCheckoutRequestId(requestId)
          toast.warning('PayMongo confirmed the earlier session expired. Click Pay Online again to confirm a replacement for this same certificate request.')
        } else if (typeof data.error === 'string' && data.error.includes('Prior checkout may be paid')) {
          setPaymentNeedsVerificationId(requestId)
          // This is a payment verification, NOT a second checkout attempt.
          await verifyExistingCheckout(requestId)
        } else {
          toast.error(data.error || 'Checkout unavailable. The existing request was not changed.')
        }
        return
      }
      setPaymentNeedsVerificationId(null)
      setExpiredCheckoutRequestId(null)
      if (!data.checkoutUrl?.startsWith('https://checkout.paymongo.com/')) {
        toast.error('Invalid payment destination.'); return
      }
      window.location.assign(data.checkoutUrl)
    } catch (error) {
      console.warn('PayMongo checkout error:', error)
      toast.error('Unable to reach payment checkout.')
    }
  }

  const payWithPayPal = async (requestId: number) => {
    if (paypalBusyId !== null) return
    setPaypalBusyId(requestId)
    try {
      const res = await fetch(`/api/backend/api/requests/${requestId}/paypal-order`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.paymentStatus === 'Paid') {
        toast.success('This request is already paid through PayPal.'); await loadRequests(); return
      }
      if (!res.ok) { toast.error(data.error || 'PayPal is not available right now.'); return }
      const url = String(data.approveUrl || '')
      if (!url.startsWith('https://www.sandbox.paypal.com/') && !url.startsWith('https://www.paypal.com/')) {
        toast.error('Invalid payment destination.'); return
      }
      window.location.assign(url)
    } catch {
      toast.error('Unable to reach PayPal.')
    } finally {
      setPaypalBusyId(null)
    }
  }

  const verifyExistingCheckout = async (requestId: number) => {
    if (verifyingCheckoutId !== null) return
    setVerifyingCheckoutId(requestId)
    try {
      // Reuse the authenticated, server-verified reconciliation endpoint.
      // This never creates a checkout and cannot mark a payment Paid unless
      // PayMongo confirms matching ID, amount, currency, and environment.
      const res = await fetch(`/api/backend/api/requests/${requestId}/payment-result`, {
        method: 'POST',
        cache: 'no-store',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setPaymentNeedsVerificationId(requestId)
        toast.warning(data.error || 'PayMongo could not verify the original transaction. No new checkout was created; contact parish staff.')
        return
      }
      await loadRequests()
      if (data.paymentStatus === 'Paid' && data.paymentMethod === 'PAYMONGO_TEST') {
        setPaymentNeedsVerificationId(null)
        toast.success('Existing sandbox payment verified and recorded. NO real money was collected; official release remains blocked.')
      } else if (data.paymentStatus === 'Paid' && data.paymentMethod === 'PAYMONGO_LIVE') {
        setPaymentNeedsVerificationId(null)
        toast.success('PayMongo verified the existing live payment. Refresh request tracking for the updated status.')
      } else {
        setPaymentNeedsVerificationId(requestId)
        toast.warning('Payment has not been independently confirmed. Do not retry checkout or pay again; ask the parish office to review this transaction.')
      }
    } catch {
      setPaymentNeedsVerificationId(requestId)
      toast.error('Payment verification could not reach the parish service. Do not retry payment; contact staff.')
    } finally {
      setVerifyingCheckoutId(null)
    }
  }

  const previewBaseFee = parishFees[activeType]
  const previewTotal = previewBaseFee

  return (
    <div>
      <h2 className="font-display text-navy-mid text-xl font-semibold mb-1">
        Document Requests
      </h2>

      <p className="font-body text-[#6b8caa] text-[14px] mb-6">
        Request baptismal, confirmation and marriage certificates.
        Your registered account information is used automatically for every request.
      </p>

      {pricingReady && (
        <section className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h3 className="font-semibold text-navy-mid text-sm">Published Parish Service Fees</h3>
          <p className="mt-1 text-xs text-slate-700">Service fees are separate from certificate-copy fees. These services require staff scheduling; this panel does not initiate online payment.</p>
          <div className="mt-3 grid gap-2 text-xs text-navy-mid sm:grid-cols-2 lg:grid-cols-3">
            <div>Baptism service: <strong>{formatPeso(serviceFees.baptism)}</strong></div>
            <div>Matrimony service: <strong>{formatPeso(serviceFees.matrimony)}</strong></div>
          </div>
          <p className="mt-2 text-xs text-slate-700">Baptismal Certificate: {formatPeso(parishFees.Baptismal)} · Confirmation Certificate: {formatPeso(parishFees.Confirmation)}. Other certificate-copy prices require parish confirmation.</p>
        </section>
      )}

      {paymentNotice && <p role="status" className="role-card">{paymentNotice}</p>}
      {successMsg && (
        <div className="bg-green-50 border border-green-200 rounded-xl p-4 flex items-start gap-3 mb-6">
          <i className="ti ti-circle-check text-green-600 text-[18px] mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-display text-green-700 text-[13px] font-semibold mb-0.5">
              Request Submitted Successfully
            </p>
            <p className="font-body text-green-600 text-[13px]">{successMsg}</p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-6">
        <button
          type="button"
          onClick={() => setView('form')}
          className={`font-display text-[12px] tracking-wider px-4 py-2 rounded-lg border transition-all ${
            view === 'form'
              ? 'bg-navy text-gold border-navy'
              : 'text-navy-mid border-gold/20 bg-white'
          }`}
        >
          <i className="ti ti-plus text-[13px] mr-1.5" />
          New Request
        </button>

        <button
          type="button"
          onClick={() => {
            void loadRequests()
            setView('history')
          }}
          className={`font-display text-[12px] tracking-wider px-4 py-2 rounded-lg border transition-all ${
            view === 'history'
              ? 'bg-navy text-gold border-navy'
              : 'text-navy-mid border-gold/20 bg-white'
          }`}
        >
          <i className="ti ti-history text-[13px] mr-1.5" />
          My Requests

          {requests.length > 0 && (
            <span className="ml-1.5 bg-gold text-navy font-display text-[10px] px-1.5 py-0.5 rounded-full">
              {requests.length}
            </span>
          )}
        </button>
      </div>

      {view === 'form' ? (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          <div className="lg:col-span-1 space-y-2">
            {REQUEST_TYPES.map(type => (
              <button
                type="button"
                key={type}
                onClick={() => {
  clearIdentity()
  setActiveType(type)

  setFormData((prev) => ({
    ...prev,
    purpose: '',
    personName: '',
    motherFullName: '',
    fatherFullName: '',
    recordDetails: '',
    recordDateHint: '',
  }))
}}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
                  activeType === type
                    ? 'bg-navy border-navy text-gold'
                    : 'bg-white border-gold/20 text-navy-mid hover:border-gold/40'
                }`}
              >
                <i
                  className={`ti ${REQUEST_TYPE_ICONS[type]} text-[18px] ${
                    activeType === type ? 'text-gold' : 'text-[#7890a6]'
                  }`}
                />
                <span className="font-display text-[12px] tracking-wide">{type}</span>
              </button>
            ))}
          </div>

          <div className="lg:col-span-3 bg-white border border-gold/20 rounded-xl p-6 shadow-sm">
            <div className="flex items-center gap-3 mb-5 pb-4 border-b border-gold/10">
              <div className="w-10 h-10 rounded-lg bg-gold/10 border border-gold/20 flex items-center justify-center">
                <i className={`ti ${REQUEST_TYPE_ICONS[activeType]} text-gold text-[18px]`} />
              </div>

              <div>
                <p className="font-display text-navy-mid text-[14px] font-semibold">
                  {activeType} Request
                </p>
                <p className="font-body text-[#6b8caa] text-[12px]">
                  Your requester information comes from your registered account.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2 rounded-xl border border-blue-100 bg-blue-50 p-5">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <p className="font-display text-navy-mid text-[12px] font-semibold">
                    Requester Information
                  </p>
                  <span className="font-body text-[11px] text-blue-700">
                    From your account
                  </span>
                </div>

                {profileLoading ? (
                  <p className="font-body text-[13px] text-slate-500">
                    Loading your account information...
                  </p>
                ) : profile ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                    <div>
                      <p className="text-slate-500">Name</p>
                      <p className="text-navy-mid font-semibold">{profile.fullName}</p>
                    </div>

                    <div>
                      <p className="text-slate-500">Email</p>
                      <p className="text-navy-mid break-all">{profile.email}</p>
                    </div>

                    <div>
                      <p className="text-slate-500">Phone</p>
                      <p className="text-navy-mid">
                        {profile.phoneNumber || 'Not provided'}
                      </p>
                    </div>


                  </div>
                ) : (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3">
                    <p className="font-body text-[13px] text-red-700">
                      Unable to load your account information. Refresh the page or log in again.
                    </p>
                  </div>
                )}
              </div>

              <div className="md:col-span-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                {!pricingReady && <p className="text-sm text-amber-700">Parish fees are unavailable. The final amount must be confirmed by staff before payment.</p>}
                <div className="flex justify-between text-[13px] mb-1">
                  <span className="text-emerald-900">Document Fee</span>
                  <span className="font-semibold text-emerald-900">
                    {previewBaseFee > 0 ? formatPeso(previewBaseFee) : 'Parish confirmation required'}
                  </span>
                </div>

                <div className="flex justify-between border-t border-emerald-200 pt-2 font-semibold text-emerald-800">
                  <span>Estimated Request Fee</span>
                  <span>{pricingReady && previewTotal > 0 ? formatPeso(previewTotal) : 'Parish confirmation required'}</span>
                </div>

                <p className="font-body text-[11px] text-emerald-700 mt-2">
                  {manualQrph
                    ? 'Once your request is approved, pay online by QR Ph (GCash, Maya or bank app) or at the parish office.'
                    : paymentMode === 'live' && checkoutConfigured
                      ? 'Online checkout is available only for approved requests with confirmed fees.'
                      : 'Online payment is not configured. Contact the parish office for approved payment arrangements.'}
                </p>
              </div>

              <div>
                <label className="block font-display text-[11px] tracking-wider text-navy-mid mb-1.5">
                  {activeType === 'Marriage' ? 'Spouse 1 full name' : 'Full name on the church record'} <span className="text-gold">*</span>
                </label>
                <input
                  value={formData.personName}
                  maxLength={150} required autoComplete="off"
                  onChange={e => handleChange('personName', e.target.value)}
                  placeholder="Name written on church record"
                  className={inputCls}
                />
              </div>

              {isSacrament && <section className="md:col-span-2 grid gap-3 sm:grid-cols-2">
                {specs.filter(field => !field.onlyWhenUnclear || askMoreFor === activeType).map(field => field.kind === 'approxDate'
                  ? <div key={field.key} className="sm:col-span-2"><ApproximateDateInput label={field.label} required={field.required}
                      today={philippineToday()} className={inputCls} value={identity[field.key] || ''}
                      onChange={value => setIdentity(previous => ({ ...previous, [field.key]: value }))} /></div>
                  : <label key={field.key}>{field.label} {field.required ? '*' : '(optional)'}
                  {field.options ? <select className={inputCls} value={identity[field.key]||''} onChange={e=>setIdentity({...identity,[field.key]:e.target.value})}>
                    <option value="">Select relationship</option>{field.options.map(v=><option key={v}>{v}</option>)}</select>
                  : <input required={field.required} maxLength={180}
                    type={field.kind==='date' || field.kind==='yearDate' ? 'date' : 'text'}
                    inputMode={['page', 'line'].includes(field.key) ? 'numeric' : undefined}
                    max={field.kind==='date' || field.kind==='yearDate' ? philippineToday() : undefined}
                    className={inputCls} value={identity[field.key]||''}
                    onChange={e => setIdentity(previous => ({
                      ...previous, [field.key]:
                        field.kind === 'name' ? sanitizePersonName(e.target.value)
                        : ['page', 'line'].includes(field.key) ? digitsOnly(e.target.value, 12)
                        : e.target.value,
                    }))}/>}
                </label>)}
                {/* Unredacted copies are no longer offered online; every request is for the standard copy. */}
                <p className="sm:col-span-2 text-sm text-slate-600">
                  No extra email code is needed. Parish staff will verify the matching record before processing your request.
                </p>
                {identityMessage && <p role="alert" className="sm:col-span-2 text-sm text-red-700">{identityMessage}</p>}
              </section>}
              {needsParentNames && (
                <div className="md:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <p className="mb-2 text-sm font-semibold text-slate-800">
                    Parents of the person named on the church record
                  </p>
                  <p className="mb-3 text-xs text-slate-600">
                    These names help staff distinguish similar records. They are not account profile details.
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {(['motherFullName', 'fatherFullName'] as const).map(key => (
                      <label key={key} className="block text-sm font-medium text-slate-800">
                        {key === 'motherFullName' ? 'Mother’s full maiden name' : 'Father’s full name'} *
                        <input className={`${inputCls} mt-1.5`} required maxLength={150}
                          autoComplete="off" value={formData[key]}
                          onChange={e => handleChange(key, e.target.value)} />
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div>
  {process.env.NEXT_PUBLIC_PARISH_RELATIVE_CLAIMS === 'enabled' && <label className="block mb-3">Approved claim number for a relative
  <input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={10} className={inputCls} value={claimId} onChange={e=>setClaimId(digitsOnly(e.target.value, 10))}/><a className="underline" href="/claims">Manage relationship claims</a></label>}
<label
    htmlFor="request-purpose"
    className="block font-display text-[11px] tracking-wider text-navy-mid mb-1.5"
  >
    Purpose <span className="text-gold">*</span>
  </label>

  <select
    id="request-purpose"
    value={formData.purpose}
    onChange={(e) => {
      handleChange('purpose', e.target.value)
    }}
    className={inputCls}
    required
  >
    <option value="">Select Purpose</option>

    {purposes.map((purpose) => (
      <option key={purpose} value={purpose}>
        {purpose}
      </option>
    ))}
  </select>
</div>

              {!isSacrament && <div>
                <label className="block font-display text-[11px] tracking-wider text-navy-mid mb-1.5">
                  Approximate Record Date (if known)
                </label>
                <input
                  type="date"
                  max={philippineToday()}
                  value={formData.recordDateHint}
                  onChange={e => handleChange('recordDateHint', e.target.value)}
                  className={inputCls}
                />
              </div>}

              <div className="md:col-span-2">
                <label className="block font-display text-[11px] tracking-wider text-navy-mid mb-1.5">
                  Notes
                </label>
                <textarea
                  rows={3} maxLength={180}
                  value={formData.notes}
                  onChange={e => handleChange('notes', e.target.value)}
                  placeholder="Additional details for the parish staff"
                  className={`${inputCls} resize-none`}
                />
              </div>
            </div>

            <fieldset className="mt-6 rounded-lg border border-slate-300 p-4">
              <legend className="px-1 text-[15px] font-semibold text-slate-900">ID you will present at pickup</legend>
              <p className="text-[14px] text-slate-700">
                The parish office will check this exact government ID before releasing the certificate.
                Only the last 4 characters are stored; the full number is kept as a secure code.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-[15px] text-slate-800">Government ID
                  <select value={pickupIdType} onChange={e => setPickupIdType(e.target.value)} className={inputCls} required>
                    <option value="">Choose an ID</option>
                    {PICKUP_ID_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
                <label className="text-[15px] text-slate-800">ID number
                  <input value={pickupIdNumber} onChange={e => setPickupIdNumber(e.target.value)} className={inputCls}
                    autoComplete="off" maxLength={40} required placeholder="As printed on the ID" />
                </label>
              </div>
              <p className="mt-2 text-[14px] text-slate-700">
                Someone collecting for you must bring your signed authorization letter, their own ID, and your ID number above.
              </p>
            </fieldset>

            <div className="mt-6 pt-4 border-t border-gold/10 flex flex-col gap-4">
              <p className="font-body text-[15px] text-[#7890a6]">
                Find your record first. You will see a preview, then send a request to pick up the stamped original at the parish office.
              </p>

              {isSacrament && (
                <div className="flex flex-col gap-3 sm:items-end">
                  <button type="button" onClick={() => void findMyRecord()} disabled={lookingUp}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border-2 border-slate-700 px-5 text-[15px] font-semibold text-slate-900 disabled:opacity-60">
                    <i className="ti ti-search text-[16px]" aria-hidden="true" />
                    {lookingUp ? 'Searching the church archives…' : 'Find My Record'}
                  </button>
                  <div aria-live="polite" className="max-w-xl text-[15px] leading-relaxed">
                    {lookupFresh && lookup.outcome === 'found' && (
                      <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-emerald-900">
                        Good news! We found your record.{recordPreview ? ' ' : ' Send your request and the parish staff will prepare it.'}
                        {recordPreview && <button type="button" onClick={() => setPreviewOpen(true)} className="ml-1 underline font-semibold">View it again</button>}
                      </p>
                    )}
                    {lookupFresh && lookup.outcome === 'multiple' && (
                      <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                        We found possible matching records, but additional verification is needed. {activeType === 'Marriage' ? 'If you know the parents’ names, add them above and search again, or ' : ''}Continue and Church Staff will check the records with you.
                      </p>
                    )}
                    {lookupFresh && lookup.outcome === 'none' && (
                      <div className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-slate-900">
                        <p>We could not find a matching record using the information provided. Please check the details or request assistance from Church Staff.</p>
                        <p className="mt-1 text-[14px] text-slate-700">Older records may be misspelled or not yet in the digital archive.</p>
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:items-end">
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={loading || profileLoading || !profile || (isSacrament && (!lookupFresh || lookup.outcome === 'none'))}
                  className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-navy px-5 text-[15px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <i className="ti ti-send text-[16px]" aria-hidden="true" />
                  {loading ? 'Sending…' : 'Send Request for Pickup'}
                </button>
                {isSacrament && lookupFresh && lookup.outcome === 'none' && (
                  <button type="button" onClick={() => void handleSubmit(true)} disabled={loading}
                    className="min-h-11 rounded-lg border border-slate-400 px-5 text-[15px] font-medium text-slate-900 disabled:opacity-50">
                    Ask the parish staff to search for me
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-700">Track actual parish request and payment records here. No SMS service is needed to view updates.</p>
            <button type="button" disabled={requestsLoading} onClick={() => void loadRequests()}
              className="min-h-11 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50">
              <i aria-hidden="true" className="ti ti-refresh mr-2" />{requestsLoading ? 'Updating…' : 'Refresh tracking'}
            </button>
          </div>
          {requestsLoading ? (
            <div className="bg-white border border-gold/20 rounded-xl p-12 text-center">
              <i className="ti ti-loader-2 animate-spin text-gold text-3xl mb-3 inline-block" />
              <p className="font-body text-[#7890a6] text-[13px]">Loading your requests...</p>
            </div>
          ) : requestsError ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-6">
              <p className="font-display text-amber-800 text-[13px] font-semibold">Unable to load requests</p>
              <p className="font-body text-amber-700 text-[12px] mt-1">{requestsError}</p>
              <button type="button" onClick={() => void loadRequests()} className="mt-3 bg-navy text-white px-3 py-2 rounded-lg font-display text-[10px] tracking-wider">Retry</button>
            </div>
          ) : requests.length === 0 ? (
            <div className="bg-white border border-gold/20 rounded-xl p-12 text-center">
              <i className="ti ti-file-plus text-gold/30 text-5xl mb-3 block" />
              <p className="font-display text-navy-mid text-[14px] font-semibold mb-1">
                No requests yet
              </p>
              <p className="font-body text-[#7890a6] text-[13px]">
                This account has no document requests yet.
              </p>
              <button
                type="button"
                onClick={() => setView('form')}
                className="mt-4 font-display text-[11px] tracking-wider text-gold border border-gold/30 px-4 py-2 rounded-lg"
              >
                Make a Request
              </button>
            </div>
          ) : (
            <div id="my-request-list" className="space-y-4 scroll-mt-20">
              {requests.map(req => {
                const displayType = toDisplayType(req.sacramentType)
                const testPayment = req.paymentStatus === 'Paid' && isTestCertificatePayment(req.paymentMethod)
                const confirmedPayment = isConfirmedCertificatePayment(req.paymentStatus, req.paymentMethod)
                const eligibleForPayment =
                  req.paymentStatus !== 'Paid' &&
                  req.totalFee > 0 &&
                  (req.status === 'Approved' || req.status === 'Ready')
                const hasUnresolvedCheckout = (Boolean(req.paymentReference?.startsWith('cs_')) &&
                  req.paymentMethod !== 'PAYMONGO_TEST_RECONCILED') ||
                  /^PAYMONGO_(TEST|LIVE)_PENDING$/.test(req.paymentMethod || '')
                const canStartCheckout = eligibleForPayment && pricingReady &&
                  checkoutConfigured && !hasUnresolvedCheckout
                const canPayOnline = canStartCheckout && paymentMode === 'live'
                // A pending checkout is not a new payment: PayMongo can return
                // the SAME active hosted page. A truly expired session requires
                // explicit separate consent before a replacement is created.
                const resumeMode: 'test' | 'live' | null = req.paymentMethod === 'PAYMONGO_TEST_PENDING' ? 'test'
                  : req.paymentMethod === 'PAYMONGO_LIVE_PENDING' ? 'live' : null
                const canResumeCheckout = eligibleForPayment && pricingReady && checkoutConfigured &&
                  Boolean(req.paymentReference?.startsWith('cs_')) && resumeMode === paymentMode
                // One original-style Pay Online action. The server determines
                // whether to create, resume, or verify the existing checkout.
                // Real-money QR Ph to the parish's own code, confirmed by Staff.
                // Used whenever live PayMongo checkout is not available, and it
                // replaces the sandbox test checkout so only real payments are taken.
                const useParishQr = manualQrph && paymentMode !== 'live'
                const qrReportOpen = req.qrphClaim?.status === 'submitted'
                const canPayByQr = useParishQr && eligibleForPayment && pricingReady && !qrReportOpen
                // PayPal replaces QR Ph: the server marks the request Paid automatically.
                const canPayByPayPal = paypal.available && eligibleForPayment && pricingReady
                const canUsePayMongo = !paypal.available && !useParishQr && req.paymentMethod !== 'PAYMONGO_TEST_RECONCILED' &&
                  (canPayOnline || canResumeCheckout)

                return (
                  <div
                    key={req.id}
                    className={`bg-white rounded-xl p-5 border shadow-sm ${
                      'border-gold/20'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-4 flex-wrap">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-10 h-10 rounded-lg border flex items-center justify-center flex-shrink-0 ${
                            'bg-gold/10 border-gold/20'
                          }`}
                        >
                          <i
                            className={`ti ${getRequestIcon(req.sacramentType)} ${
                              'text-gold'
                            } text-[17px]`}
                          />
                        </div>

                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-display text-navy-mid text-[13px] font-semibold">
                              {displayType}
                            </p>
                          </div>

                          <p className="font-body text-[#7890a6] text-[11px] mt-0.5">
                            Requester: {req.requesterName || 'Unavailable'} · IFI-REQ-{req.id.toString().padStart(4, '0')}
                            {req.createdAt ? ` · Submitted ${formatFullDay(req.createdAt)}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`flex-shrink-0 font-display text-[10px] tracking-wider border px-2.5 py-0.5 rounded-full ${getStatusStyle(
                            req.status
                          )}`}
                        >
                          {req.status}
                        </span>

                        <span
                          className={`flex-shrink-0 font-display text-[10px] tracking-wider border px-2.5 py-0.5 rounded-full ${
                            confirmedPayment
                              ? 'bg-green-50 text-green-700 border-green-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {certificatePaymentLabel(req.paymentStatus, req.paymentMethod)}
                        </span>
                      </div>
                    </div>

                    <details><summary>Request details</summary><RequestDetails request={req} documentType={displayType} /></details>

                    <div className="mt-4 pt-3 border-t border-gold/10 flex items-center justify-between gap-3 flex-wrap">
                      <div>
                        {req.status === 'Pending' && (
                          <p className="font-body text-[15px] text-[#7890a6]">
                            Waiting for parish staff review.
                          </p>
                        )}

                        {req.status === 'Approved' && req.paymentStatus !== 'Paid' && (
                          <p className="font-body text-[15px] text-amber-700">
                            {hasUnresolvedCheckout
                              ? canResumeCheckout
                                ? paymentNeedsVerificationId === req.id
                                  ? 'PayMongo reported a previous payment attempt. Click Pay Online to verify it before any new checkout.'
                                : expiredCheckoutRequestId === req.id
                                  ? 'The previous PayMongo session expired. Click Pay Online again to confirm a replacement for this same request.'
                                  : 'An earlier checkout exists. Pay Online will reopen the same PayMongo checkout, not create a second one.'
                                : 'A previous checkout is awaiting verification. Do not attempt another payment; contact the parish office.'
                              : canPayOnline
                                ? 'Your request is approved. Online checkout is available.'
                                : canPayByPayPal
                                  ? 'Your request is approved. Pay online with PayPal using the button below.'
                                : canPayByQr
                                  ? 'Your request is approved. Pay online by QR Ph using the button below.'
                                  : 'Your request is approved. Online payment is not available; coordinate payment with the parish office.'}
                          </p>
                        )}

                        {req.status === 'Approved' && confirmedPayment && (
                          <p className="font-body text-[15px] text-green-700">
                            Payment confirmed. The parish is preparing your stamped certificate.
                          </p>
                        )}

                        {req.status === 'Ready' && req.paymentStatus !== 'Paid' && (
                          <p className="font-body text-[15px] text-amber-700">
                            {hasUnresolvedCheckout
                              ? canResumeCheckout
                                ? paymentNeedsVerificationId === req.id
                                  ? 'A payment attempt may have succeeded. Pay Online will verify the existing payment without charging again.'
                                : expiredCheckoutRequestId === req.id
                                  ? 'The prior PayMongo session expired. Click Pay Online to confirm a replacement for the same request.'
                                  : 'Your document is ready. Pay Online reopens the same PayMongo checkout when it is still active.'
                                : 'Your document is prepared, but an earlier checkout is still unverified. Do not retry payment; contact parish staff.'
                              : canPayOnline
                                ? 'Your stamped certificate is ready for pickup. Pay online now or at the parish office.'
                                : canPayByPayPal
                                  ? 'Your stamped certificate is ready for pickup. Pay with PayPal now, or pay at the parish office.'
                                : canPayByQr
                                  ? 'Your stamped certificate is ready for pickup. Pay by QR Ph now, or pay at the parish office.'
                                  : 'Your stamped certificate is ready for pickup. Pay at the parish office and bring a valid ID.'}
                          </p>
                        )}

                        {req.status === 'Ready' && req.pickupQueueNumber ? (
                          <div className="mx-5 mb-3 flex items-center gap-3 rounded-lg border-2 border-emerald-700/40 bg-emerald-50 p-3">
                            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-800 text-xl font-bold text-white">{req.pickupQueueNumber}</span>
                            <p className="text-[16px] text-emerald-950"><b>Pickup queue no. {req.pickupQueueNumber}</b><br />Show this number and a valid ID at the parish office.</p>
                          </div>
                        ) : null}

                        {req.status === 'Ready' && confirmedPayment && (
                          <p className="font-body text-[15px] text-blue-700">
                            Paid and ready for pickup. Bring a valid ID to the parish office.
                          </p>
                        )}

                        {req.status === 'Released' && confirmedPayment && (
                          <p className="font-body text-[15px] text-green-700">
                            You picked up your stamped certificate at the parish office.
                          </p>
                        )}

                        {req.paymentStatus === 'Unpaid' && req.paymentMethod === 'PAYMONGO_TEST_RECONCILED' && ['Approved','Ready'].includes(req.status) && (
                          <p role="status" className="font-body text-[12px] text-amber-800">
                            The previous sandbox transaction was reconciled; no real money was received. Arrange an authorized cash payment with the parish office before release.
                          </p>
                        )}

                        {testPayment && ['Approved', 'Ready', 'Released'].includes(req.status) && (
                          <p role="status" className="font-body text-[12px] text-amber-800">
                            This is a test payment, not real money. Your certificate cannot be released until the parish office verifies real payment or an official receipt. Please contact staff before attempting another checkout.
                          </p>
                        )}

                        {req.status === 'Cancelled' && (
                          <p className="font-body text-[15px] text-slate-600">You cancelled this unpaid request.</p>
                        )}
                        {req.status === 'Rejected' && (
                          <p className="font-body text-[15px] text-red-600">
                            This request was rejected. Check the admin remarks for details.
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {req.status === 'Pending' && req.paymentStatus !== 'Paid' && !req.paymentReference && (
                          <button type="button"
                            onClick={() => void performRequestAction(req.id, 'cancel')}
                            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-display text-[11px] text-red-700 hover:bg-red-100">
                            Cancel Request
                          </button>
                        )}
                        {req.status === 'Released' && (
                          <button type="button"
                            disabled={certificateViewBusyId !== null}
                            onClick={() => void viewReleasedCertificate(req.id, `${String(req.sacramentType || 'certificate').toLowerCase()} certificate`)}
                            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--color-wine)] px-4 py-2 font-display text-[13px] font-semibold text-white hover:bg-[var(--color-wine-dark)] disabled:opacity-60">
                            <i className="ti ti-eye text-[16px]" aria-hidden="true" />
                            {certificateViewBusyId === req.id ? 'Opening…' : 'View my certificate'}
                          </button>
                        )}
                        {['Cancelled', 'Rejected', 'Released'].includes(req.status) && (
                          <button type="button"
                            onClick={() => void performRequestAction(req.id, 'hide')}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-display text-[11px] text-slate-700 hover:bg-slate-50"
                            title="Hide from your personal view without deleting the parish record">
                            Hide From My History
                          </button>
                        )}
                        {canPayByPayPal && (
                          <button
                            type="button"
                            disabled={paypalBusyId !== null}
                            onClick={() => void payWithPayPal(req.id)}
                            className="inline-flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg bg-[#0070ba] px-4 py-2 font-display text-[12px] font-semibold text-white transition-colors hover:bg-[#005ea6] disabled:opacity-60"
                            aria-label={`Pay ${formatPeso(req.totalFee)} with PayPal for request IFI-REQ-${String(req.id).padStart(4, '0')}`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <i className="ti ti-brand-paypal text-[16px]" aria-hidden="true" />
                              {paypalBusyId === req.id ? 'Opening PayPal…' : `Pay ${formatPeso(req.totalFee)} with PayPal`}
                            </span>
                            <span className="text-[10px]">{paypal.mode === 'sandbox' ? 'PayPal sandbox · test, no real money' : 'PayPal account or card'}</span>
                          </button>
                        )}

                        {canPayByQr && (
                          <button
                            type="button"
                            onClick={() => setQrPay({ id: req.id, amount: req.amountDue ?? req.totalFee, fee: req.totalFee })}
                            className="inline-flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg bg-emerald-600 px-4 py-2 font-display text-[12px] font-semibold text-white transition-colors hover:bg-emerald-700"
                            aria-label={`Pay Online ${formatPeso(req.totalFee)} with QR Ph (GCash, Maya or bank) for request IFI-REQ-${String(req.id).padStart(4, '0')}`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <i className="ti ti-qrcode text-[16px]" aria-hidden="true" />
                              {`Pay Online ${formatPeso(req.totalFee)}`}
                            </span>
                            <span className="text-[10px]">{req.amountDue !== undefined && req.amountDue < req.totalFee
                              ? `Demo charge ${formatPeso(req.amountDue)} · QR Ph` : 'QR Ph · GCash, Maya or bank'}</span>
                          </button>
                        )}

                        {canUsePayMongo && (
                          <button
                            type="button"
                            disabled={verifyingCheckoutId !== null}
                            onClick={() => void payMongoCheckout(
                              req.id, paymentMode, expiredCheckoutRequestId === req.id
                            )}
                            className="inline-flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-lg bg-emerald-600 px-4 py-2 font-display text-[12px] font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                            aria-label={`Pay Online ${formatPeso(req.totalFee)} via PayMongo for request IFI-REQ-${String(req.id).padStart(4, '0')}`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <i className="ti ti-credit-card text-[16px]" aria-hidden="true" />
                              {verifyingCheckoutId === req.id ? 'Verifying previous payment…' : `Pay Online ${formatPeso(req.totalFee)}`}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {req.qrphClaim && req.qrphClaim.status !== 'confirmed' && (
                      <div role="status" className={`mt-3 rounded-lg border p-3 text-[14px] ${
                        req.qrphClaim.status === 'submitted'
                          ? 'border-violet-200 bg-violet-50 text-violet-900'
                          : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                        {req.qrphClaim.status === 'submitted'
                          ? <>Payment reported (reference <span className="font-mono font-semibold">{req.qrphClaim.referenceNumber}</span>, {formatPeso(req.qrphClaim.amount)}). The parish office is checking it; your request will show Paid once confirmed.</>
                          : req.qrphClaim.status === 'rejected'
                            ? <>The parish office could not find your payment with reference <span className="font-mono font-semibold">{req.qrphClaim.referenceNumber}</span>{req.qrphClaim.reviewNote ? ': ' + req.qrphClaim.reviewNote : '.'} Check the reference number and send it again, or visit the parish office.</>
                            : <>Your QR Ph payment record was reversed by the parish office{req.qrphClaim.reviewNote ? ': ' + req.qrphClaim.reviewNote : '.'} Please contact the parish office.</>}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {!requestsLoading && !requestsError && requests.length > 0 && (
            <Pager page={historyPage} pages={historyPages} total={historyTotal} disabled={requestsLoading}
              label="Request history pages" anchorId="my-request-list" onPage={setHistoryPage} />
          )}
        </div>
      )}
      {qrPay !== null && (
        <QrPayDialog requestId={qrPay.id} amount={qrPay.amount} fee={qrPay.fee} onClose={() => setQrPay(null)}
          onSubmitted={async () => {
            setQrPay(null)
            toast.success('Payment reference sent. The parish office will confirm it, usually within one office day.')
            await loadRequests()
          }} />
      )}
      {certificateView && (
        <CertificateViewDialog image={certificateView.image} label={certificateView.label} onClose={() => setCertificateView(null)} />
      )}
      {previewOpen && recordPreview && lookupFresh && (
        <RecordPreviewDialog image={recordPreview} documentLabel={activeType + ' certificate'}
          note={formData.notes} onNoteChange={value => handleChange('notes', value)}
          sending={loading} error={identityMessage} onClose={() => setPreviewOpen(false)} onSend={() => void handleSubmit()} />
      )}
    </div>
  )
}
