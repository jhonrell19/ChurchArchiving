/**
 * Rotate ONLY the existing Administrator (ADMIN) credential in one transaction.
 * All secrets are supplied through temporary process environment variables.
 * Never creates staff accounts and never reveals passwords or hashes.
 */
import bcrypt from 'bcryptjs'
import { prisma } from '../src/lib/prisma'

const forbidden = ['Admin12345', 'Password123!']

function emailFromEnv(key: string): string {
  const value = (process.env[key] || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new Error(`${key} must be an existing staff login email.`)
  }
  return value
}

function passwordFromEnv(key: string): string {
  const value = process.env[key] || ''
  if (value.length < 16 || value.length > 128 || !/[A-Z]/.test(value) ||
      !/[a-z]/.test(value) || !/\d/.test(value) || !/[^a-zA-Z0-9]/.test(value)) {
    throw new Error(`${key} must be 16–128 characters with upper/lowercase, a number and a symbol.`)
  }
  if (forbidden.includes(value)) throw new Error(`${key} cannot use a demonstration password.`)
  return value
}

async function main() {
  if (process.env.STAFF_PASSWORD_ROTATION !== 'YES') {
    throw new Error('Set STAFF_PASSWORD_ROTATION=YES to authorize rotation.')
  }
  const mainEmail = emailFromEnv('MAIN_ADMIN_EMAIL')
  const mainPassword = passwordFromEnv('MAIN_ADMIN_PASSWORD')

  // Fail closed if the email is mistyped or belongs to the wrong account.
  const mainUser = await prisma.user.findUnique({ where: { email: mainEmail }, select: { id: true, role: true } })
  if (!mainUser || mainUser.role !== 'ADMIN') {
    throw new Error('Main Admin email does not match an existing ADMIN account. No changes made.')
  }
  const mainHash = await bcrypt.hash(mainPassword, 12)

  await prisma.$transaction(async tx => {
    const main = await tx.user.update({
      where: { id: mainUser.id, role: 'ADMIN' },
      data: { password: mainHash },
    })
    await tx.session.deleteMany({ where: { userId: main.id } })
    await tx.passwordResetToken.deleteMany({ where: { userId: main.id } })
  })
  console.log('PASS: the Administrator password was rotated; its sessions and reset tokens were revoked.')
  console.log('NEXT: verify the login privately. Admin MFA is still required before public rollout.')
}

main().catch(error => {
  console.error('STOP: staff rotation was not completed:', error.message)
  process.exitCode = 1
}).finally(async () => { await prisma.$disconnect() })
