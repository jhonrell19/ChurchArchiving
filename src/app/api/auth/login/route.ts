import { isActiveMember } from '@/lib/membership'
import { supervisorProvisioned } from '@/lib/staffProvisioning'
import { evidenceEnabled, pendingEvidenceResponse } from '@/lib/membershipEvidence'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'

import {
  createSession,
  isUserProfileComplete,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  STAFF_SESSION_MAX_AGE_SECONDS,
} from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { MFA_PENDING_COOKIE, MFA_PENDING_MAX_AGE, issueStaffMfaChallenge, mfaKeyConfigured, staffMfaDisabled } from '@/lib/staffMfa'
import { normalizeEmail, normalizePhone, PH_PHONE_RE, toE164PhilippinePhone } from '@/lib/validation'
import { loginAllowed, loginFailed, loginSucceeded, mfaAllowed } from '@/lib/loginThrottle'

// bcrypt hash of a random throwaway string (cost 12, same as real accounts),
// made once per server start.
let dummyHash: Promise<string> | null = null
const getDummyHash = () => (dummyHash ??= bcrypt.hash(randomBytes(16).toString('hex'), 12))

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null)
    // Parishioners may sign in with their email or their VERIFIED mobile number.
    const rawIdentifier = typeof body?.email === 'string' ? body.email.trim() : ''
    const phoneLogin = !rawIdentifier.includes('@') && PH_PHONE_RE.test(normalizePhone(rawIdentifier))
    const email = phoneLogin ? 'phone:' + toE164PhilippinePhone(rawIdentifier) : normalizeEmail(rawIdentifier)
    const password =
      typeof body?.password === 'string' ? body.password : ''

    if (!email || !password) {
      return NextResponse.json(
        { message: 'Email (or mobile number) and password are required.' },
        { status: 400 }
      )
    }

    if (!loginAllowed(email)) {
      return NextResponse.json({ message: 'Too many attempts. Try again later.' },
        { status: 429, headers: { 'Retry-After': '900' } })
    }

    let user = null
    if (phoneLogin) {
      // Only a number that passed SMS verification, still on the profile, and
      // belonging to exactly one parishioner account can be used to sign in.
      const e164 = email.slice('phone:'.length)
      const matches = await prisma.phoneVerification.findMany({
        where: { phoneNumber: e164, verifiedAt: { not: null }, user: { is: { role: 'USER', phoneNumber: e164 } } },
        select: { userId: true }, take: 2,
      })
      if (matches.length === 1) user = await prisma.user.findUnique({ where: { id: matches[0].userId } })
    } else {
      user = await prisma.user.findUnique({ where: { email } })
    }

    // Compare against a fixed dummy hash when the email is unknown, so the
    // response time does not reveal which emails have accounts.
    const passwordMatches = await bcrypt.compare(password, user?.password || await getDummyHash())
    if (!user || !passwordMatches) {
      loginFailed(email)
      return NextResponse.json(
        { message: phoneLogin
            ? 'Invalid mobile number or password. Mobile sign-in works only after your number is verified in My Account; otherwise use your email.'
            : 'Invalid email or password.' },
        { status: 401 }
      )
    }

    if (user && !user.accountEnabled) {
      return NextResponse.json({ message: 'This account is disabled. Contact the parish office.' }, { status: 403 })
    }

    if (!user.emailVerified && !supervisorProvisioned(user)) {
      return NextResponse.json({
        message: 'Choose Resend verification email, then open the link in your account inbox.',
        verificationRequired: true,
      }, { status: 403 })
    }

    if (user.role === 'USER' && !isActiveMember(user.membershipStatus)) {
      if (evidenceEnabled() && user.emailVerified && user.membershipStatus === 'pending') return pendingEvidenceResponse(user.id)
      return NextResponse.json(
        { message: user.membershipStatus === 'rejected'
            ? 'Your parish membership registration was not approved. Contact the parish office.'
            : 'Your email is verified. The parish office still needs to approve your membership; you will get an email when it is approved.',
          approvalPending: user.membershipStatus !== 'rejected' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    // Password alone must not grant staff a full browser session, unless the server
    // owner has switched authenticator codes off (STAFF_MFA_MODE=off, demo data only).
    if (user.role !== 'USER' && !staffMfaDisabled()) {
      if (!mfaKeyConfigured()) {
        return NextResponse.json({ message: 'Staff MFA is not configured on this server. Contact the system administrator.' }, { status: 503 })
      }
      if (!mfaAllowed(user.id)) {
        return NextResponse.json({ message: 'Too many incorrect authenticator codes. Try again in 15 minutes.' },
          { status: 429, headers: { 'Retry-After': '900' } })
      }
      const pendingToken = await issueStaffMfaChallenge(user.id)
      loginSucceeded(email)
      const response = NextResponse.json(
        { message: 'Complete authenticator verification.', mfaRequired: true },
        { headers: { 'Cache-Control': 'no-store' } }
      )
      response.cookies.delete(SESSION_COOKIE)
      response.cookies.set(MFA_PENDING_COOKIE, pendingToken, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict', path: '/', maxAge: MFA_PENDING_MAX_AGE,
      })
      return response
    }

    loginSucceeded(email)
    const needsProfileCompletion =
      user.role === 'USER' &&
      !(await isUserProfileComplete(user))

    const { token } = await createSession(user.id, user.role !== 'USER')

    const response = NextResponse.json(
      {
        message: 'Login successful.',
        needsProfileCompletion,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          firstName: user.firstName,
          middleName: user.middleName,
          surname: user.surname,
          phoneNumber: user.phoneNumber,
          emailVerified: user.emailVerified,
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    )

    response.cookies.delete(MFA_PENDING_COOKIE)
    response.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: user.role === 'USER' ? SESSION_MAX_AGE_SECONDS : STAFF_SESSION_MAX_AGE_SECONDS,
    })

    response.cookies.set('token', '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      expires: new Date(0),
    })

    return response
  } catch (error) {
    console.error('LOGIN ERROR:', error)

    return NextResponse.json(
      { message: 'Login failed.' },
      { status: 500 }
    )
  }
}
