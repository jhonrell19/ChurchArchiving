/**
 * Parishioner membership approval by the Administrator is switched OFF for now:
 * a verified parishioner can sign in right away. Set MEMBERSHIP_APPROVAL_REQUIRED=yes
 * to bring the approval step back once the parish provides the data it needs.
 * A rejected registration stays blocked either way.
 */
export function membershipApprovalRequired() {
  return (process.env.MEMBERSHIP_APPROVAL_REQUIRED || '').toLowerCase() === 'yes'
}

export function isActiveMember(status: string | null | undefined) {
  if (status === 'approved') return true
  return !membershipApprovalRequired() && status === 'pending'
}

/** Status stored for a new parishioner account. */
export function newMemberStatus() {
  return membershipApprovalRequired() ? 'pending' : 'approved'
}

/** Prisma filter for members who may receive parish messages. */
export function activeMemberFilter() {
  return membershipApprovalRequired() ? 'approved' : { in: ['approved', 'pending'] }
}
