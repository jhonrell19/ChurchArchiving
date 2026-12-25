import { NextRequest, NextResponse } from 'next/server'
import type { Role } from '@prisma/client'
import { getCurrentUser } from '@/lib/auth'
import { isSupervisor } from '@/lib/portalConfig'


const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'cookie',
  'content-length',
  'accept-encoding',
])

function isAllowed(role: Role, method: string, path: string) {
  const m = method.toUpperCase()

  if (path.startsWith('files/') || path.startsWith('download/')) {
    const filePath = path.replace(/^(files|download)\//, '')
    const homilyMedia = filePath.startsWith('uploads/masses/') ||
      filePath.startsWith('uploads/transcriptions/')
    // Flask also validates each file path against its owning record.
    if (role === 'ADMIN') return m === 'GET' && homilyMedia
    if (role === 'STAFF') return m === 'GET' && !homilyMedia
    return m === 'GET'
  }

  if (/^api\/requests\/\d+\/identity-proof$/.test(path)) return m === 'GET' && ['STAFF'].includes(role)
  // Uploaded government ID: read (nothing stored), upload/see review, Staff blurred/logged photo and review.
  if (path === 'api/id-read') return m === 'POST' && role === 'USER'
  if (/^api\/requests\/\d+\/id-document$/.test(path)) return (m === 'GET' && (role === 'USER' || role === 'STAFF')) || (m === 'POST' && role === 'USER')
  if (/^api\/id-documents\/\d+\/photo$/.test(path)) return m === 'GET' && role === 'STAFF'
  if (/^api\/id-documents\/\d+\/review$/.test(path)) return m === 'POST' && role === 'STAFF'
  // Recipient verification at pickup and fraud reports (Flask re-checks roles and scope).
  if (/^api\/requests\/\d+\/verification$/.test(path)) return m === 'GET' && role === 'STAFF'
  if (/^api\/requests\/\d+\/(verify-recipient|fraud-report)$/.test(path)) return m === 'POST' && role === 'STAFF'
  if (path === 'api/fraud-reports') return m === 'GET' && role === 'ADMIN'
  if (/^api\/fraud-reports\/\d+$/.test(path)) return m === 'PATCH' && role === 'ADMIN'
  if (/^api\/requests\/\d+\/payment-result$/.test(path)) return m === 'POST' && role === 'USER'
  if (path === 'api/appointments') return m === 'GET' || m === 'POST'
  if (path === 'api/claims') return m === 'GET' || (m === 'POST' && role === 'USER')
  if (/^api\/claims\/\d+\/proof$/.test(path)) return m === 'GET' && role !== 'USER'
  if (/^api\/claims\/\d+\/review$/.test(path)) return m === 'POST' && role !== 'USER'

  if (path === 'api/reports/members' || path === 'api/reports/schedules') return role === 'ADMIN' && (m === 'GET' || m === 'POST')
  if (/^api\/reports\/schedules\/\d+\/latest$/.test(path)) return role === 'ADMIN' && m === 'GET'
  if (path === 'api/reports/certificates') return m === 'GET' && (role === 'ADMIN' || role === 'STAFF')

  if (path === 'api/health') {
    return m === 'GET'
  }

  if (path.startsWith('api/user/')) {
    return role === 'USER' && m === 'GET'
  }

   if (path === 'api/requests/pricing') {
    if (m === 'GET') {
      return ['USER', 'ADMIN', 'STAFF'].includes(role)
    }

    if (m === 'PATCH') {
      return role === 'ADMIN'
    }

    return false
  }

  // Pickup queue: stamped certificates waiting at the parish office, oldest first.
  if (path === 'api/requests/pickup-queue') return m === 'GET' && ['STAFF', 'ADMIN'].includes(role)

  if (path === 'api/requests') {
    if (m === 'POST') return role === 'USER'
    if (m === 'GET') return ['USER', 'STAFF'].includes(role)
    return false
  }

  if (/^api\/requests\/\d+\/(cancel|hide)$/.test(path)) {
    return m === 'POST' && role === 'USER'
  }

  if (/^api\/requests\/\d+$/.test(path)) {
    return m === 'GET' && ['USER', 'STAFF'].includes(role)
  }

if (
  /^api\/requests\/\d+\/paymongo-checkout$/.test(path)
) {
  return m === 'POST' && role === 'USER'
}

  // Find My Record: parishioners only; Flask answers found / multiple / none and nothing else.
  if (path === 'api/requests/archive-lookup') return m === 'POST' && role === 'USER'

  // Walk-in requests: Church Staff at the office counter, no parishioner account.
  if (path === 'api/requests/walk-in') return m === 'POST' && role === 'STAFF'

  if (path === 'api/requests/cash-capability') {
    return m === 'GET' && ['STAFF'].includes(role)
  }

  // Staff-verified QR Ph: parish QR image (everyone signed in may view; Administrator uploads),
  // parishioner reports a reference, Staff confirm it against the PayMongo dashboard.
  if (path === 'api/payment-qr') {
    if (m === 'GET') return ['USER', 'STAFF', 'ADMIN'].includes(role)
    return m === 'POST' && role === 'ADMIN'
  }
  // YouTube Data API: Administrator checks a pasted link or whether channel upload is set up.
  if (path === 'api/youtube/config' || path === 'api/youtube/lookup') return m === 'GET' && role === 'ADMIN'
  // PayPal: the parishioner starts and finishes their own order; Flask checks PayPal's answer.
  if (/^api\/requests\/\d+\/paypal-(order|capture)$/.test(path)) return m === 'POST' && role === 'USER'
  if (/^api\/requests\/\d+\/paypal-check$/.test(path)) return m === 'POST' && (role === 'USER' || role === 'STAFF')
  // A parishioner may view (not download) their own certificate after pickup.
  if (/^api\/requests\/\d+\/certificate-view$/.test(path)) return m === 'GET' && role === 'USER'
  if (/^api\/requests\/\d+\/qrph-claim$/.test(path)) return m === 'POST' && role === 'USER'
  if (/^api\/requests\/\d+\/qrph-review$/.test(path)) return m === 'POST' && ['STAFF'].includes(role)

  if (/^api\/requests\/\d+\/(cash-receipt|reconcile-test-payment)$/.test(path)) {
    return m === 'POST' && ['STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/(status|attach-document|select-record)$/.test(path)) {
    return m === 'PATCH' && ['STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/(release-document|generate-document)$/.test(path)) {
    return m === 'POST' && ['STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/download$/.test(path)) {
    return m === 'GET' && ['USER', 'STAFF'].includes(role)
  }

  // Watermarked FOR VIEWING ONLY preview; Flask re-checks the requester and payment.
  if (/^api\/requests\/\d+\/preview$/.test(path)) {
    return m === 'GET' && ['USER', 'STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/lookup-suggestion$/.test(path)) {
    return m === 'POST' && ['STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/release-proof$/.test(path)) {
    return m === 'GET' && ['STAFF'].includes(role)
  }

  if (/^api\/requests\/\d+\/release-record$/.test(path)) {
    return m === 'GET' && ['STAFF'].includes(role)
  }

  if (path === 'api/office/audit-logs') return m === 'GET' && role === 'ADMIN'
  if (path.startsWith('api/archive/')) {
    if (['api/archive/deleted-documents', 'api/archive/audit-logs'].includes(path)) return false
    if (/\/(delete|restore)$/.test(path)) return false
    return role === 'STAFF'
  }

  if (path === 'api/masses') {
    if (m === 'GET') return role === 'USER' || role === 'ADMIN'
    return role === 'ADMIN'
  }

  if (path.startsWith('api/masses/')) {
    return role === 'ADMIN'
  }

  if (path === 'api/transcriptions') {
    return m === 'GET' && (role === 'USER' || role === 'ADMIN')
  }

  if (path === 'api/announcements') {
    if (m === 'GET') return role === 'USER' || role === 'ADMIN'
    return role === 'ADMIN'
  }

  if (path.startsWith('api/announcements/')) {
    return role === 'ADMIN'
  }

  return false
}

function forceRoleScope(url: URL, role: Role, path: string) {
  const scopedPaths = new Set([
    'api/requests',
    'api/archive/documents',
    'api/archive/deleted-documents',
  ])

  if (!scopedPaths.has(path)) return

  void role
  url.searchParams.delete('scope')
}

async function forward(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const user = await getCurrentUser()

  if (!user) {
    return NextResponse.json({ message: 'Unauthorized.' }, { status: 401 })
  }

  const { path: segments } = await context.params
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\/%?#]/.test(segment))) {
    return NextResponse.json({error:'Invalid path'}, {status:400})
  }
  const path = segments.join('/')

  if (!isAllowed(user.role, request.method, path)) {
    return NextResponse.json({ message: 'Forbidden.' }, { status: 403 })
  }

  // The account must have verified its email at sign-up; no extra code is
  // required for each new certificate request.
  if (path === 'api/requests' && request.method.toUpperCase() === 'POST' &&
      user.role === 'USER' && !user.emailVerified) {
    return NextResponse.json(
      { message: 'Verify your account email before requesting a certificate.' },
      { status: 403 }
    )
  }

  const flaskBase = process.env.FLASK_API_URL
  const internalKey = process.env.FLASK_INTERNAL_KEY

  if (!flaskBase || !internalKey) {
    console.error('BACKEND PROXY ERROR: FLASK_API_URL or FLASK_INTERNAL_KEY is missing.')
    return NextResponse.json(
      { message: 'Backend service is not configured.' },
      { status: 500 }
    )
  }

  const incomingUrl = new URL(request.url)
  const upstreamUrl = new URL(`/${path}`, flaskBase)
  upstreamUrl.search = incomingUrl.search
  forceRoleScope(upstreamUrl, user.role, path)

  const headers = new Headers()
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value)
    }
  })

  const fullName = [user.firstName, user.middleName, user.surname]
    .filter(Boolean)
    .join(' ')
    .trim()

  // Request a plain upstream representation; Node fetch may transparently
  // decompress compressed responses before we forward the body.
  headers.set('accept-encoding', 'identity')

  headers.set('x-internal-key', internalKey)
  headers.set('x-user-id', String(user.id))
  headers.set('x-user-role', user.role)
  headers.set('x-user-email', user.email)
  headers.set('x-user-name', fullName || user.email)
  headers.set('x-user-phone', user.phoneNumber || '')
  // Always set (overwrites anything the browser sent): the website decides who the
  // Main Administrator is (PARISH_SUPER_ADMIN_ID on this service); Flask trusts it
  // only because the request also carries the internal key.
  headers.set('x-user-main-admin', isSupervisor(user) ? '1' : '0')


  // Allow a free instance to wake. Restrict the deadline to interactive reads.
  const interactiveRead = request.method === 'GET' && (path.startsWith('api/archive/documents/') || [
    'api/health', 'api/requests', 'api/archive/documents', 'api/announcements',
    'api/user/dashboard-summary', 'api/masses', 'api/transcriptions', 'api/archive/deleted-documents',
  ].includes(path))
  const deadline = interactiveRead ? AbortSignal.timeout(90_000) : undefined
  try {
    // Mass creation uses multipart/form-data. Re-encode its parts instead of
    // forwarding a raw byte buffer with an inherited boundary header: the
    // upstream Flask parser must receive a matching Content-Type/boundary.
    // All other API endpoints retain their existing forwarding behavior.
    let body: ArrayBuffer | FormData | undefined
    if (['GET', 'HEAD'].includes(request.method.toUpperCase())) {
      body = undefined
    } else if (
      path === 'api/masses' &&
      request.method.toUpperCase() === 'POST' &&
      (request.headers.get('content-type') || '').toLowerCase().startsWith('multipart/form-data')
    ) {
      const massForm = await request.formData()
      const title = massForm.get('title')

      if (typeof title !== 'string' || !title.trim()) {
        console.error('Mass upload: multipart title field missing at Next.js proxy.')
        return NextResponse.json(
          { error: 'Mass title was not received by the Next.js API. Check the form request payload.' },
          { status: 400 }
        )
      }

      // fetch() sets the correct multipart boundary for the new FormData.
      // Do NOT pass the browser's original Content-Type/boundary through.
      headers.delete('content-type')
      body = massForm
    } else {
      body = await request.arrayBuffer()
    }

    const send = () => fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: deadline,
    })

    let upstreamResponse: Response
    try {
      upstreamResponse = await send()
      if (interactiveRead && [502, 503, 504].includes(upstreamResponse.status)) {
        await upstreamResponse.body?.cancel()
        throw new Error('Temporary upstream failure')
      }
    } catch (error) {
      if (!interactiveRead || deadline?.aborted || request.signal.aborted) throw error
      await new Promise(resolve => setTimeout(resolve, 2000))
      if (deadline?.aborted || request.signal.aborted) throw error
      upstreamResponse = await send()
    }

    // Post-commit notifications: ONLY the authoritative Flask response may
    // supply the request id/owner/status. This is not client-provided input.
    // Failure to enqueue/deliver must not change an approved request, payment,
    // or returned HTTP status.
    if (upstreamResponse.ok && process.env.PARISH_STATUS_NOTIFICATIONS === 'enabled') {
      const method = request.method.toUpperCase()
      const eventAction =
        (path === 'api/requests' && method === 'POST') ? 'submitted' :
        (/^api\/requests\/\d+\/status$/.test(path) && method === 'PATCH') ? 'status' :
        (/^api\/requests\/\d+\/release-document$/.test(path) && method === 'POST') ? 'ready' :
        (/^api\/requests\/\d+\/(cash-receipt|reconcile-test-payment|qrph-review|paypal-capture|paypal-check|paypal-order)$/.test(path) && method === 'POST') ? 'payment' :
        (/^api\/requests\/\d+\/cancel$/.test(path) && method === 'POST') ? 'cancelled' :
        null
      if (eventAction) {
        try {
          const result = await upstreamResponse.clone().json()
          const snapshot = result?.request || (
            eventAction === 'payment' && result?.ok && Number.isSafeInteger(result.requestId)
              ? { id: result.requestId, requesterUserId: result.requesterUserId,
                  sacramentType: result.sacramentType, paymentStatus: result.paymentStatus,
                  paymentMethod: result.paymentMethod, paymentReference: result.paymentReference }
              : null
          )
          if (snapshot && Number.isSafeInteger(snapshot.id) &&
              snapshot.requesterUserId > 0) {
            const { queueRequestNotification } = await import('@/lib/statusNotifications')
            await queueRequestNotification(eventAction, snapshot)
          }
        } catch {
          // Preserve the staff mutation response. The outbox is additive and
          // a missing migration/Resend/txtBee must NEVER roll back a payment.
          console.warn('STATUS NOTICE: Could not record the post-commit event.')
        }
      }
    }

    const responseHeaders = new Headers()
    for (const key of [
      'content-type',
      'content-disposition',
      'retry-after',
      // Do not copy upstream Content-Length: fetch() may decompress the body,
      // making the original length stale and truncating JSON in the browser.
      'content-range',
      'accept-ranges',
      'cache-control',
      'last-modified',
      'etag',
    ]) {
      const value = upstreamResponse.headers.get(key)
      if (value) responseHeaders.set(key, value)
    }

    responseHeaders.set('Cache-Control', 'no-store')

    return new NextResponse(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    })
  } catch (error) {
    if (deadline?.aborted) {
      return NextResponse.json({ message: 'The parish service took too long. Please try again.' }, { status: 504 })
    }
    console.error('BACKEND PROXY FETCH ERROR:', error)
    return NextResponse.json(
      { message: 'The parish records service is unavailable. Please try again.' },
      { status: 502 }
    )
  }
}

export const GET = forward
export const POST = forward
export const PUT = forward
export const PATCH = forward
export const DELETE = forward
