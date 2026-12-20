import { supervisorProvisioned } from '@/lib/staffProvisioning'
import { renderParishEmail } from '@/lib/emailTemplate'
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authEmailAllowed } from '@/lib/authEmailLimit'
import { createPasswordResetToken } from '@/lib/accountTokens'
import { appBaseUrl, sendTransactionalEmail, isTransactionalEmailConfigured } from '@/lib/email'
import { normalizeEmail } from '@/lib/validation'

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null)
    const email = normalizeEmail(body?.email)
    if (!email) return NextResponse.json({ message: 'Email is required.' }, { status: 400 })
    if (!isTransactionalEmailConfigured()) {
      return NextResponse.json({ message: 'Email recovery is temporarily unavailable.' }, { status: 503 })
    }

    const user = await prisma.user.findUnique({ where: { email } })
    if (!user || supervisorProvisioned(user)) {
      return NextResponse.json({ message: 'If that account exists, a password reset link has been prepared.' })
    }

    const previous = await prisma.passwordResetToken.findFirst({
      where: { userId: user.id }, orderBy: { createdAt: 'desc' },
    })
    if (previous && Date.now() - previous.createdAt.getTime() < 60_000) {
      return NextResponse.json({ message: 'If that account exists, please check your email.' })
    }
    if (!authEmailAllowed(user.email)) {
      // Same reply as success: never reveal whether the account exists.
      return NextResponse.json({ message: 'If that account exists, please check your email.' })
    }
    const token = await createPasswordResetToken(user.id)
    const resetUrl = `${appBaseUrl(req.url)}/reset-password?token=${encodeURIComponent(token)}`
    const mail = await sendTransactionalEmail({
      to: user.email,
      subject: 'Reset your IFI Maragondon parish account password',
      html: renderParishEmail({
        baseUrl: appBaseUrl(req.url), heading: 'Reset your password',
        paragraphs: ['We received a request to reset the password of your IFI Maragondon Smart Parish account.'],
        button: { label: 'Reset password', url: resetUrl },
        note: 'This link expires in 1 hour. If you did not ask for a reset, ignore this email; your password stays the same.',
        reason: 'You are getting this email because a password reset was requested for this address on the IFI Maragondon parish website.',
      }),
    })

    return NextResponse.json({
      message: mail.sent
        ? 'If that account exists, please check your email.'
        : 'Email recovery is temporarily unavailable. Try again later.',
    })
  } catch (error) {
    console.error('FORGOT PASSWORD ERROR:', error)
    return NextResponse.json({ message: 'Unable to start password recovery.' }, { status: 500 })
  }
}
