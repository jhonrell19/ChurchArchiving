import {registerWithPolicy,PolicyChanged} from '@/lib/portalConfig'
import { renderParishEmail } from '@/lib/emailTemplate'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { NextResponse } from 'next/server'

import { createEmailVerificationToken } from '@/lib/accountTokens'
import {
  appBaseUrl,
  sendTransactionalEmail,
  isTransactionalEmailConfigured,
} from '@/lib/email'
import { prisma } from '@/lib/prisma'
import { authEmailAllowed } from '@/lib/authEmailLimit'
import { BREACHED_MESSAGE, passwordIsBreached } from '@/lib/breachedPassword'
import {
  EMAIL_RE,
  NAME_RE,
  cleanName,
  normalizeEmail,
  validateInternationalPhone,
  validatePassword,
} from '@/lib/validation'
import { firstDetailError, validateMemberDetails } from '@/lib/memberDetails'
import { membershipApprovalRequired, newMemberStatus } from '@/lib/membership'

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null)

    if (body?.privacyConsent !== true) {
      return NextResponse.json({ message: 'Please accept the Privacy Notice to register.' }, { status: 400 })
    }

    const firstName = cleanName(body?.firstName)
    const middleName = cleanName(body?.middleName)
    const surname = cleanName(body?.surname)
    const rawPhone = typeof body?.phoneNumber === 'string' ? body.phoneNumber.trim() : ''
    // Registration accepts optional Philippine mobile numbers only.
    // Normalize accepted numbers to E.164 for storage and future SMS integrations.
    const phoneNumber = rawPhone && /^09\d{9}$/.test(rawPhone)
      ? validateInternationalPhone(rawPhone, 'PH')
      : null
    const email = normalizeEmail(body?.email)
    const password =
      typeof body?.password === 'string'
        ? body.password
        : ''
    const confirmPassword =
      typeof body?.confirmPassword === 'string'
        ? body.confirmPassword
        : ''

    if (
      !firstName ||
      !surname ||
      !email ||
      !password ||
      !confirmPassword
    ) {
      return NextResponse.json(
        { message: 'Please complete all required fields.' },
        { status: 400 }
      )
    }

    if (
      !NAME_RE.test(firstName) ||
      !NAME_RE.test(surname) ||
      (middleName && !NAME_RE.test(middleName))
    ) {
      return NextResponse.json(
        { message: 'Please enter valid name fields.' },
        { status: 400 }
      )
    }

    const details = validateMemberDetails(body)
    if (!details.ok) {
      return NextResponse.json(
        { message: firstDetailError(details.errors), fieldErrors: details.errors },
        { status: 400 }
      )
    }

    if (rawPhone && !phoneNumber) {
      return NextResponse.json(
        {
          message:
            'Enter an 11-digit Philippine mobile number starting with 09, or leave it blank. Format does not prove who holds the number.',
        },
        { status: 400 }
      )
    }

    if (!EMAIL_RE.test(email)) {
      return NextResponse.json(
        { message: 'Please enter a valid email address.' },
        { status: 400 }
      )
    }

    if (password !== confirmPassword) {
      return NextResponse.json(
        { message: 'Passwords do not match.' },
        { status: 400 }
      )
    }

    const passwordErrors = validatePassword(password, { email, names: [firstName, surname] })

    if (passwordErrors.length) {
      return NextResponse.json(
        {
          message: `Password needs ${passwordErrors.join(', ')}.`,
        },
        { status: 400 }
      )
    }

    // No public development verification URL: require a real mail provider
    // before creating an account that cannot be activated by the owner.
    if (!isTransactionalEmailConfigured()) {
      return NextResponse.json(
        { message: 'Email verification is temporarily unavailable. Please contact the parish office.' },
        { status: 503 }
      )
    }

    const existingEmailUser = await prisma.user.findUnique({
      where: { email },
    })

    if (existingEmailUser) {
      return NextResponse.json(
        { message: 'Email is already registered.' },
        { status: 409 }
      )
    }

    if (await passwordIsBreached(password)) {
      return NextResponse.json({ message: BREACHED_MESSAGE }, { status: 400 })
    }

    if (!authEmailAllowed(email)) {
      return NextResponse.json(
        { message: 'Too many verification emails were requested. Please try again later.' },
        { status: 429, headers: { 'Retry-After': '3600' } }
      )
    }

    const hashedPassword = await bcrypt.hash(password, 12)

    const user = await registerWithPolicy(
      {
        firstName,
        middleName: middleName || null,
        surname,
        phoneNumber,
        email,
        password: hashedPassword,
        role: 'USER',
        membershipStatus: newMemberStatus(),
        emailVerified: false,
        memberProfile: {
          create: {
            ...details.value,
            birthDate: new Date(details.value.birthDate + 'T00:00:00Z'),
          },
        },
      }, body?.policyVersion)

    const emailToken = await createEmailVerificationToken(user.id)
    const verifyUrl = `${appBaseUrl(
      req.url
    )}/verify-email?token=${encodeURIComponent(emailToken)}`

    const mail = await sendTransactionalEmail({
      to: user.email,
      subject: 'Verify your IFI Maragondon parish account',
      // Do not interpolate user-entered names into an email HTML template.
      html: renderParishEmail({
        baseUrl: appBaseUrl(req.url), heading: 'Welcome! Please verify your email address.',
        paragraphs: ['Thank you for registering with the IFI Maragondon Smart Parish System. Confirm that this email address is yours to finish creating your account.'],
        steps: ['Press the button below to verify your email.', 'Wait for the parish office to approve your membership.', 'Sign in and request certificates online.'],
        button: { label: 'Verify email address', url: verifyUrl },
        note: 'This link expires in 24 hours. If you did not register, you can ignore this email.',
        reason: 'You are getting this email because this address was used to register on the IFI Maragondon parish website.',
      }),
    })

    return NextResponse.json(
      {
        message: mail.sent
          ? (membershipApprovalRequired()
            ? 'Account created. Verify your email, then wait for parish administrator approval before signing in.'
            : 'Account created. Open the link we emailed you to verify your address, then sign in.')
          : 'Account created but the email could not be delivered. Please use Resend Verification later or contact the parish office.',
        verificationRequired: true,
        phoneLineStatus: 'not_checked',
        phoneStatusNote: phoneNumber ? 'Phone format checked. After verifying your email and signing in, you can verify your mobile number by SMS in your profile.' : undefined,
      },
      { status: 201 }
    )
  } catch (error) {
    if(error instanceof PolicyChanged) return NextResponse.json({message:'The privacy notice changed. Refresh, read the notice, and consent again.'},{status:409})
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return NextResponse.json(
        { message: 'Email is already registered.' },
        { status: 409 }
      )
    }

    console.error('REGISTER ERROR:', error)

    return NextResponse.json(
      { message: 'Unable to create account.' },
      { status: 500 }
    )
  }
}
