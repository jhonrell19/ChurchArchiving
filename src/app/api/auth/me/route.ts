import { NextResponse } from 'next/server'

import {
  getCurrentUser,
  isUserProfileComplete,
} from '@/lib/auth'
import { prisma } from '@/lib/prisma'

export async function GET() {
  try {
    const user = await getCurrentUser()

    if (!user) {
      return NextResponse.json(
        { message: 'Please log in again.' },
        {
          status: 401,
          headers: {
            'Cache-Control': 'no-store',
          },
        }
      )
    }

    let details: Record<string, string> | null = null
    if (user.role === 'USER') {
      try {
        const row = await prisma.memberProfile.findUnique({ where: { userId: user.id } })
        if (row) details = {
          birthDate: row.birthDate.toISOString().slice(0, 10), sex: row.sex,
          civilStatus: row.civilStatus, addressLine: row.addressLine,
          barangay: row.barangay, municipality: row.municipality, province: row.province,
        }
      } catch { details = null }
    }

    const fullName = [
      user.firstName,
      user.middleName,
      user.surname,
    ]
      .filter(Boolean)
      .join(' ')
      .trim()

    return NextResponse.json(
      {
        user: {
          id: user.id,
          firstName: user.firstName,
          middleName: user.middleName,
          surname: user.surname,
          phoneNumber: user.phoneNumber,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerified,
          createdAt: user.createdAt,
          fullName: fullName || user.email,
          details,
        },
        profileComplete:
          user.role === 'USER'
            ? (await isUserProfileComplete(user))
            : true,
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    )
  } catch (error) {
    console.error('PROFILE ERROR:', error)

    return NextResponse.json(
      {
        message: 'Unable to load profile information.',
      },
      { status: 500 }
    )
  }
}
