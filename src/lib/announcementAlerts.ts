import { createHash } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { flushPendingNotifications, notificationFeatureEnabled } from '@/lib/statusNotifications'
import { activeMemberFilter } from '@/lib/membership'

/** Queue one alert per opted-in parishioner for a currently published announcement.
 * Idempotent: each (announcement, parishioner) pair has a fixed event key. */
export async function queueAnnouncementAlerts(id: number, actorEmail: string | null) {
  const [notice] = await prisma.$queryRaw<{ title: string; body: string | null; category: string | null;
    starts: Date | null; ends: Date | null }[]>`
    SELECT a.title, a.body, a.category, s.starts_at AS starts, s.ends_at AS ends
    FROM parish_private.announcement a
    JOIN parish_private.announcement_slide s ON s.announcement_id=a.id
    WHERE a.id=${id} AND a.active=TRUE
      AND s.starts_at <= (now() AT TIME ZONE 'Asia/Manila')::date
      AND s.ends_at >= (now() AT TIME ZONE 'Asia/Manila')::date
  `
  if (!notice) return null
  let last = 0, queued = 0, eligible = 0
  const message = announcementMessage(notice)
  for (let round = 0; round < 20; round++) {
    const subscribers = await prisma.notificationPreference.findMany({
      where: {
        userId: { gt: last },
        OR: [{ announcementEmail: true }, { announcementSms: true }],
        user: { is: { role: 'USER', membershipStatus: activeMemberFilter(), emailVerified: true, accountEnabled: true } },
      },
      orderBy: { userId: 'asc' }, take: 250, select: { userId: true },
    })
    if (!subscribers.length) break
    last = subscribers[subscribers.length - 1].userId
    const created = await prisma.notificationEvent.createMany({
      data: subscribers.map(sub => ({
        userId: sub.userId, requestId: 0, office: 'public', kind: 'announcement:' + id, message,
        eventKey: createHash('sha256').update(`announcement:${id}:${sub.userId}`).digest('hex'),
      })),
      skipDuplicates: true,
    })
    queued += created.count
    eligible += subscribers.length
    if (subscribers.length < 250) break
  }
  if (queued > 0) {
    await prisma.$executeRaw`
      INSERT INTO parish_private.audit_log("user",action,created_at)
      VALUES(${actorEmail || 'Automatic'},${'Queued notification for notice #' + id + ' to ' + queued + ' opted-in account(s)'},now())
    `
  }
  return { queued, eligible }
}

// The free TextBee plan allows 50 SMS a day; leave room for request updates.
const AUTO_SEND_LIMIT = 30

/** Sends waiting announcement alerts, oldest first, up to the automatic limit. */
export async function sendQueuedAnnouncementAlerts(limit = AUTO_SEND_LIMIT) {
  let processed = 0
  while (processed < limit) {
    const batch = await flushPendingNotifications('public', Math.min(5, limit - processed))
    if (!batch.processed) break
    processed += batch.processed
  }
  return processed
}

export const announcementAutoSendEnabled = () =>
  notificationFeatureEnabled() && process.env.PARISH_STATUS_AUTO_SEND === 'enabled'

/** After an announcement is saved: queue and send without a Administrator click.
 * Runs in the background; a failure leaves the alerts queued for the manual button. */
export function autoAnnounce(id: number, actorEmail: string | null) {
  if (!announcementAutoSendEnabled()) return
  void (async () => {
    try {
      const result = await queueAnnouncementAlerts(id, actorEmail)
      if (result && result.queued > 0) await sendQueuedAnnouncementAlerts()
    } catch {
      console.warn('Automatic announcement alerts did not finish; they stay in the delivery queue.')
    }
  })()
}

let lastCatchUp = 0
/** Announcements scheduled for a later day get their alerts on the first site
 * visit once they start (no paid scheduler needed). At most every 10 minutes. */
export function catchUpAnnouncementAlerts(now = Date.now()) {
  if (!announcementAutoSendEnabled() || now - lastCatchUp < 10 * 60 * 1000) return
  lastCatchUp = now
  void (async () => {
    try {
      const due = await prisma.$queryRaw<{ id: number }[]>`
        SELECT DISTINCT a.id FROM parish_private.announcement a
        JOIN parish_private.announcement_slide s ON s.announcement_id=a.id
        WHERE a.active=TRUE
          AND s.starts_at <= (now() AT TIME ZONE 'Asia/Manila')::date
          AND s.ends_at >= (now() AT TIME ZONE 'Asia/Manila')::date
          AND NOT EXISTS (SELECT 1 FROM parish_auth."NotificationEvent" e
                          WHERE e.kind = 'announcement:' || a.id::text)
        ORDER BY a.id LIMIT 5
      `
      let queued = 0
      for (const row of due) queued += (await queueAnnouncementAlerts(row.id, null))?.queued || 0
      if (queued > 0) await sendQueuedAnnouncementAlerts()
    } catch {
      console.warn('Announcement alert catch-up skipped.')
    }
  })()
}

const day = (value: Date | null) => value
  ? new Date(value).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  : ''
/** Same text for SMS and email (the email shows each "Label: value" line as a row). Max 350 characters. */
export function announcementMessage(notice: { title: string; body?: string | null; category?: string | null;
  starts?: Date | null; ends?: Date | null }) {
  const short = (value: string | null | undefined, size: number) => {
    const text = (value || '').replace(/\s+/g, ' ').trim()
    return text.length > size ? text.slice(0, size - 3).trimEnd() + '...' : text
  }
  const from = day(notice.starts ?? null), to = day(notice.ends ?? null)
  const rows: [string, string][] = [
    ['Category', short(notice.category, 30)],
    ['Posted until', to && to !== from ? to : from],
    ['Details', short(notice.body, 140)],
  ]
  const lines = ['IFI Maragondon Parish: New parish announcement: "' + short(notice.title, 90) + '"',
    ...rows.filter(([, v]) => v).map(([k, v]) => k + ': ' + v),
    'Next: Sign in to the parish website to see the full announcement and calendar.']
  return lines.join('\n').slice(0, 350)
}
