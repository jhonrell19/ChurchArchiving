import { notFound } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth'
import { isSupervisor } from '@/lib/portalConfig'
import FraudReports from './FraudReports'

export default async function FraudReportsPage() {
  if (!isSupervisor(await getCurrentUser())) notFound()
  return <FraudReports />
}
