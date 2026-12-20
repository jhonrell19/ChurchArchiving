import 'server-only'

import { createHash } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { appBaseUrl, isTransactionalEmailConfigured, sendTransactionalEmail } from '@/lib/email'
import { isActiveMember } from '@/lib/membership'
import { renderParishEmail } from '@/lib/emailTemplate'

/** Snapshot ONLY from a successful authenticated Flask mutation or verified webhook. */
export type NotificationSnapshot = {
  id: number
  requesterUserId?: number | null
  sacramentType?: string | null
  status?: string | null
  paymentStatus?: string | null
  paymentMethod?: string | null
  paymentReference?: string | null
  generatedFile?: string | null
  personName?: string | null
  purpose?: string | null
  totalFee?: number | string | null
  remarks?: string | null
}
export type NotificationAction = 'submitted' | 'status' | 'ready' | 'payment' | 'cancelled'
export function notificationFeatureEnabled() {
  return process.env.PARISH_STATUS_NOTIFICATIONS === 'enabled'
}

/** Every SMS and email starts with this so parishioners know who sent it. */
export const SENDER_PREFIX = 'IFI Maragondon Parish: '
// NotificationEvent.message is VARCHAR(350); TextBee splits longer SMS into parts.
const MESSAGE_LIMIT = 350
const clip = (value: unknown, size: number) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return text.length > size ? text.slice(0, size - 3).trimEnd() + '...' : text
}
function certificateName(type?: string | null) {
  const clean = clip(type, 30).toLowerCase()
  if (!clean) return 'certificate'
  return clean.charAt(0).toUpperCase() + clean.slice(1) + ' certificate'
}
function peso(value: unknown) {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? 'PHP ' + amount.toFixed(2) : ''
}
const METHOD_NAMES: Record<string, string> = {
  PAYPAL_LIVE: 'PayPal', CASH: 'Cash at the parish office',
  QRPH_VERIFIED: 'QR Ph', PAYMONGO_LIVE: 'Online payment',
}
/** One message for both channels: a headline, "Label: value" lines, then "Next:". */
function compose(headline: string, rows: [string, string][], next?: string, prefix = SENDER_PREFIX) {
  const kept = rows.filter(([, value]) => value)
  const build = () => [prefix + headline, ...kept.map(([label, value]) => label + ': ' + value),
    ...(next ? ['Next: ' + next] : [])].join('\n')
  // Drop the least important rows (the last ones) until the message fits; keep the request code.
  while (build().length > MESSAGE_LIMIT && kept.length > 1) kept.pop()
  return build().slice(0, MESSAGE_LIMIT)
}

export function deriveEvent(action: NotificationAction, req: NotificationSnapshot) {
  if (!Number.isSafeInteger(req.id) || req.id <= 0) return null
  const code = 'IFI-REQ-' + String(req.id).padStart(4, '0')
  const cert = certificateName(req.sacramentType)
  const person = clip(req.personName, 40)
  const fee = peso(req.totalFee)
  const paid = req.paymentStatus === 'Paid'
  const base: [string, string][] = [['Request', code], ['Certificate', cert === 'certificate' ? '' : cert]]
  const payment = paid ? 'Paid' : (fee ? 'Unpaid - ' + fee : '')
  if (action === 'submitted' && req.status === 'Pending')
    return { kind: 'submitted', text: compose('Your ' + cert + ' request was received.',
      [...base, ['For', person], ['Purpose', clip(req.purpose, 40)]],
      'Staff will check the parish records. We will message you once it is approved.') }
  if (action === 'cancelled' && req.status === 'Cancelled')
    return { kind: 'cancelled', text: compose('Your ' + cert + ' request was cancelled.', base,
      'Your request history stays in My Requests. You may send a new request anytime.') }
  if (action === 'status') {
    if (req.status === 'Approved')
      return { kind: 'approved', text: compose('Your ' + cert + ' request was approved.',
        [...base, ['For', person], ['Amount due', paid ? '' : fee], ['Payment', paid ? 'Paid' : '']],
        paid ? 'Staff will now prepare your certificate. We will message you when it is ready.'
          : 'Pay online with PayPal in My Requests, or pay in cash at the parish office.') }
    if (req.status === 'Rejected')
      return { kind: 'rejected', text: compose('Your ' + cert + ' request needs your attention.',
        [...base, ['Staff note', clip(req.remarks, 120)]],
        'Log in to read the staff note, or visit the parish office for help.') }
    // Staff mark the stamped certificate ready from the request panel (status step).
    if (req.status === 'Ready')
      return { kind: 'ready', text: compose('Your ' + cert + ' is ready for pickup.',
        [...base, ['Payment', payment], ['Pickup', 'Parish office, 7PFQ+5G5 Maragondon'],
          ['Hours', 'Mon-Fri, 8:00 AM-5:00 PM'], ['For', person]],
        paid ? 'Bring a valid ID when you claim it.'
          : 'Bring a valid ID and the fee, or pay online in My Requests first.') }
    if (req.status === 'Released')
      return { kind: 'released', text: compose('Your ' + cert + ' was released.', [...base, ['For', person]],
        'The signed, dry-sealed paper is your official copy. You can view a copy anytime in My Requests.') }
  }
  if (action === 'ready' && req.status === 'Ready' && req.generatedFile)
    return { kind: 'ready', text: compose('Your ' + cert + ' has been prepared.', [...base, ['Payment', payment]],
      'Bring a valid ID to the parish office, Mon-Fri, 8:00 AM-5:00 PM.') }
  if (action === 'payment') {
    const method = (req.paymentMethod || '').toUpperCase()
    const reference = clip(req.paymentReference, 40)
    if (req.paymentStatus === 'Paid' && (method === 'DEMO' || method.startsWith('PAYMONGO_TEST')))
      return { kind: 'payment-test', text: compose('Simulated payment recorded for ' + code + '.', [],
        'NO real funds were collected; this does not permit certificate release.', 'IFI Maragondon Parish TEST: ') }
    if (req.paymentStatus === 'Paid' && ['PAYMONGO_LIVE', 'CASH', 'QRPH_VERIFIED', 'PAYPAL_LIVE'].includes(req.paymentMethod || ''))
      return { kind: 'payment-confirmed', text: compose('Payment received for your ' + cert + ' request.',
        [...base, ['Paid with', METHOD_NAMES[req.paymentMethod || ''] || ''], ['Reference', reference]],
        'Staff will prepare your certificate. We will message you when it is ready for pickup.') }
    if (req.paymentStatus === 'Unpaid' && req.paymentMethod === 'PAYMONGO_TEST_RECONCILED')
      return { kind: 'payment-test-reconciled', text: compose('A previous TEST-only payment for ' + code + ' was corrected.', [],
        'No real funds were received. Please coordinate authorized payment with the parish office.') }
    if (req.paymentStatus === 'Unpaid' && req.paymentMethod === 'QRPH_REVERSED')
      return { kind: 'payment-reversed', text: compose('A QR Ph payment record for ' + code + ' was reversed.', [],
        'Contact the parish office for details.') }
    if (req.paymentStatus === 'Unpaid' && req.paymentMethod === 'CASH_REVERSED')
      return { kind: 'payment-reversed', text: compose('A cash payment record for ' + code + ' was reversed.', [],
        'Contact the parish office for details.') }
  }
  return null
}

/** Turns a stored notice (the same text as the SMS) into the branded email. */
export function noticeEmail(message: string, options: { announcement: boolean; baseUrl: string; firstName?: string | null }) {
  const lines = message.split('\n').map(line => line.trim()).filter(Boolean)
  const first = lines.shift() || ''
  const test = /^(IFI Maragondon Parish|Smart Parish) TEST:/.test(first)
  const heading = (test ? 'TEST: ' : '') + first.replace(/^(IFI Maragondon Parish|Smart Parish)( TEST)?:\s*/, '')
  const details: [string, string][] = []
  const steps: string[] = []
  for (const line of lines) {
    const match = /^([A-Za-z][A-Za-z ]{0,20}): (.+)$/.exec(line)
    if (match && match[1] === 'Next') steps.push(match[2])
    else if (match) details.push([match[1], match[2]])
    else steps.push(line)
  }
  const code = details.find(([label]) => label === 'Request')?.[1]
  const subject = clip((options.announcement ? 'Parish announcement: ' + heading.replace(/^New parish announcement:?\s*/i, '')
    : heading.replace(/\.$/, '') + (code ? ' – ' + code : '')), 120)
  const base = options.baseUrl.replace(/\/$/, '')
  const html = renderParishEmail({
    baseUrl: base, preview: heading, greetingName: options.firstName, heading,
    paragraphs: options.announcement
      ? ['The parish has posted a new announcement. Here are the details:']
      : ['Here is the latest update on your certificate request.'],
    details, steps,
    button: options.announcement
      ? { label: 'View parish announcements', url: base + '/' }
      : { label: 'View my request', url: base + '/dashboard' },
    reason: options.announcement
      ? 'You are getting this email because you turned on parish announcement emails. To stop them, update your notification preferences in My Account.'
      : 'You are getting this email because you requested a certificate through the IFI Maragondon Smart Parish System.',
  })
  return { subject, html }
}
export function deliveryKey(action: NotificationAction, req: NotificationSnapshot) {
  const event = deriveEvent(action, req)
  if (!event) return null
  const unique = [req.id, req.requesterUserId, event.kind,
    action === 'payment' ? req.paymentReference || '' : ''].join(':')
  return createHash('sha256').update(unique).digest('hex')
}
export function notificationOffice(_sacramentType?: string | null): 'main' {
  return 'main'
}
/** Persist after Flask commit. Never compromise financial state on SMS failure. */
export async function queueRequestNotification(action: NotificationAction, req: NotificationSnapshot) {
  if (!notificationFeatureEnabled()) return { queued: false, reason: 'disabled' }
  if (!Number.isSafeInteger(req.requesterUserId) || (req.requesterUserId || 0) <= 0)
    return { queued: false, reason: 'no_parishioner' }
  const details = deriveEvent(action, req)
  const eventKey = deliveryKey(action, req)
  if (!details || !eventKey) return { queued: false, reason: 'no_transition' }
  const user = await prisma.user.findUnique({
    where: { id: req.requesterUserId! },
    select: { id: true, role: true, emailVerified: true, membershipStatus: true },
  })
  if (!user || user.role !== 'USER' || !user.emailVerified ||
      !isActiveMember(user.membershipStatus))
    return { queued: false, reason: 'inactive_member' }
  try {
    const created = await prisma.notificationEvent.create({
      data: {
        eventKey, userId: user.id, requestId: req.id,
        office: notificationOffice(req.sacramentType),
        kind: details.kind, message: details.text,
      },
      select: { id: true },
    })
    // Off by default on free Render to avoid delaying staff payment writes.
    if (process.env.PARISH_STATUS_AUTO_SEND === 'enabled')
      await dispatchNotification(created.id, notificationOffice(req.sacramentType))
    return { queued: true, eventId: created.id }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002')
      return { queued: false, reason: 'already_queued' }
    throw error
  }
}
type Channel = 'email' | 'sms'
type Office = 'main' | 'public'
async function dispatchChannel(id: number, office: Office, channel: Channel) {
  // Claim atomically across concurrent requests to avoid provider duplicates.
  const claimed = await prisma.notificationEvent.updateMany({
    where: channel === 'email' ? { id, office, emailState: 'pending' } :
      { id, office, smsState: 'pending' },
    data: channel === 'email' ? { emailState: 'processing', emailAttemptedAt: new Date() } :
      { smsState: 'processing', smsAttemptedAt: new Date() },
  })
  if (claimed.count !== 1) return false
  try {
    const record = await prisma.notificationEvent.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            email: true, emailVerified: true, role: true, membershipStatus: true, firstName: true,
            phoneNumber: true,
            phoneVerification: { select: { phoneNumber: true, verifiedAt: true } },
            notificationPreference: { select: { smsUpdates: true, emailUpdates: true, announcementEmail: true, announcementSms: true } },
          },
        },
      },
    })
    if (!record || record.office !== office || record.user.role !== 'USER' ||
        !isActiveMember(record.user.membershipStatus) || !record.user.emailVerified) {
      await prisma.notificationEvent.update({ where: { id },
        data: channel === 'email' ? { emailState: 'skipped' } : { smsState: 'skipped' } })
      return false
    }
    const announcement = record.kind.startsWith('announcement:')
    if (announcement) {
      const announcementId = Number(record.kind.slice('announcement:'.length))
      if (!Number.isSafeInteger(announcementId) || announcementId <= 0) {
        await prisma.notificationEvent.update({where:{id},data:channel==='email'?{emailState:'skipped'}:{smsState:'skipped'}})
        return false
      }
      // Never send announcements that have passed their publication deadline.
      const available = await prisma.$queryRaw<{id:number}[]>`
        SELECT a.id FROM parish_private.announcement a
        JOIN parish_private.announcement_slide s ON s.announcement_id=a.id
        WHERE a.id=${announcementId} AND a.active=TRUE
          AND s.starts_at <= (now() AT TIME ZONE 'Asia/Manila')::date
          AND s.ends_at >= (now() AT TIME ZONE 'Asia/Manila')::date
      `
      if(!available.length){
        await prisma.notificationEvent.update({where:{id},data:channel==='email'?{emailState:'skipped'}:{smsState:'skipped'}})
        return false
      }
    }
    if (channel === 'email') {
      if (process.env.PARISH_NOTIFICATION_EMAIL !== 'enabled' ||
          (announcement
            ? record.user.notificationPreference?.announcementEmail !== true
            : record.user.notificationPreference?.emailUpdates === false)) {
        await prisma.notificationEvent.update({ where: { id }, data: { emailState: 'skipped' } })
        return false
      }
      if (!isTransactionalEmailConfigured()) {
        await prisma.notificationEvent.update({ where: { id }, data: { emailState: 'rejected' } })
        return false
      }
      const mail = noticeEmail(record.message, {
        announcement, baseUrl: appBaseUrl(), firstName: record.user.firstName,
      })
      const sent = await sendTransactionalEmail({ to: record.user.email, subject: mail.subject, html: mail.html })
      // Unknown provider failures may be accepted remotely; do not auto-retry.
      await prisma.notificationEvent.update({ where: { id },
        data: { emailState: sent.sent ? 'accepted' : 'uncertain' } })
      return sent.sent
    }
    const phone = record.user.phoneNumber
    const phoneVerified = !!(phone && /^\+639\d{9}$/.test(phone) &&
      record.user.phoneVerification?.verifiedAt &&
      record.user.phoneVerification.phoneNumber === phone)
    if (process.env.PARISH_NOTIFICATION_SMS !== 'enabled' ||
        process.env.PHONE_OTP_PROVIDER !== 'textbee' ||
        !(announcement
          ? record.user.notificationPreference?.announcementSms
          : record.user.notificationPreference?.smsUpdates) || !phoneVerified) {
      await prisma.notificationEvent.update({ where: { id }, data: { smsState: 'skipped' } })
      return false
    }
    if (!process.env.TEXTBEE_API_KEY?.trim()) {
      await prisma.notificationEvent.update({ where: { id }, data: { smsState: 'rejected' } })
      return false
    }
    const payload: { recipients: string[]; message: string; deviceId?: string; simSlotIndex?: number } = {
      recipients: [phone!], message: record.message,
    }
    if (process.env.TEXTBEE_DEVICE_ID?.trim()) payload.deviceId = process.env.TEXTBEE_DEVICE_ID.trim()
    const slot = process.env.TEXTBEE_SIM_SLOT_INDEX
    if (slot && /^[0-7]$/.test(slot)) payload.simSlotIndex = Number(slot)
    const res = await fetch('https://api.textbee.dev/api/v1/gateway/send-sms', {
      method: 'POST', cache: 'no-store',
      headers: { 'x-api-key': process.env.TEXTBEE_API_KEY.trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    })
    const result = await res.json().catch(() => ({})) as {
      smsBatchId?: string
      data?: { smsBatchId?: string; success?: boolean }
    }
    const accepted = res.ok && result.data?.success !== false
    const batch = result.data?.smsBatchId || result.smsBatchId
    await prisma.notificationEvent.update({ where: { id },
      data: {
        smsState: accepted ? 'accepted' : (res.status >= 500 ? 'uncertain' : 'rejected'),
        smsBatchId: accepted && typeof batch === 'string' && batch.length <= 128 ? batch : null,
      },
    })
    // HTTP success means QUEUED by textbee, NOT delivered to handset.
    return accepted
  } catch {
    await prisma.notificationEvent.update({ where: { id },
      data: channel === 'email' ? { emailState: 'uncertain' } : { smsState: 'uncertain' },
    }).catch(() => undefined)
    // Timeout might happen after sending. Never automatically repeat.
    return false
  }
}
export async function dispatchNotification(id: number, office: Office) {
  if (!notificationFeatureEnabled()) return { processed: false, acceptedChannels: 0 }
  const result = await Promise.allSettled([
    dispatchChannel(id, office, 'email'),
    dispatchChannel(id, office, 'sms'),
  ])
  return { processed: true, acceptedChannels: result.filter(r => r.status === 'fulfilled' && r.value).length }
}
export async function flushPendingNotifications(office: Office, limit = 5) {
  if (!notificationFeatureEnabled()) return { processed: 0, enabled: false, acceptedChannels: 0 }
  const pending = await prisma.notificationEvent.findMany({
    where: { office, OR: [{ emailState: 'pending' }, { smsState: 'pending' }] },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
    take: Math.max(1, Math.min(5, limit)),
  })
  let acceptedChannels = 0
  for (const event of pending) {
    const sent = await dispatchNotification(event.id, office)
    acceptedChannels += sent.acceptedChannels
  }
  return { processed: pending.length, acceptedChannels, enabled: true }
}
