import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { getCurrentUser, getRoleHome } from '@/lib/auth'

export default async function StaffLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser()
  if (!user) redirect('/login')
  if (user.role !== 'STAFF') {
    redirect(getRoleHome(user.role))
  }
  return children
}
