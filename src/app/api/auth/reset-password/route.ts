import { supervisorProvisioned } from '@/lib/staffProvisioning'
import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { hashAccountToken } from '@/lib/accountTokens'
import { validatePassword, validateStaffPassword } from '@/lib/validation'
import { BREACHED_MESSAGE, passwordIsBreached } from '@/lib/breachedPassword'

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null)
    const token = typeof body?.token === 'string' ? body.token : ''
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : ''

    if (!token || !newPassword) {
      return NextResponse.json({ message: 'Token and new password are required.' }, { status: 400 })
    }

    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashAccountToken(token) },
    })

    if (!record || record.expiresAt.getTime() <= Date.now()) {
      if (record) await prisma.passwordResetToken.delete({ where: { id: record.id } }).catch(() => undefined)
      return NextResponse.json({ message: 'Reset link is invalid or expired.' }, { status: 400 })
    }

    const user = await prisma.user.findUnique({ where: { id: record.userId }, select: { role: true, membershipStatus: true, accountEnabled: true } })
    if (!user || !user.accountEnabled || supervisorProvisioned(user)) return NextResponse.json({ message: 'Account unavailable.' }, { status: 403 })
    const passwordErrors = user.role === 'USER' ? validatePassword(newPassword) : validateStaffPassword(newPassword)
    if (passwordErrors.length) {
      return NextResponse.json({ message: `Password needs ${passwordErrors.join(', ')}.` }, { status: 400 })
    }
    if (Buffer.byteLength(newPassword) > 72) return NextResponse.json({ message: 'Use at most 72 bytes.' }, { status: 400 })
    if (await passwordIsBreached(newPassword)) return NextResponse.json({ message: BREACHED_MESSAGE }, { status: 400 })
    const hashedPassword = await bcrypt.hash(newPassword, 12)
    await prisma.$transaction([
      prisma.user.update({ where: { id: record.userId }, data: { password: hashedPassword, ...(user.role === 'STAFF' ? { emailVerified: true } : {}) } }),
      prisma.session.deleteMany({ where: { userId: record.userId } }),
      prisma.passwordResetToken.deleteMany({ where: { userId: record.userId } }),
    ])

    return NextResponse.json({ message: 'Password reset successfully.' })
  } catch (error) {
    console.error('RESET PASSWORD ERROR:', error)
    return NextResponse.json({ message: 'Unable to reset password.' }, { status: 500 })
  }
}
