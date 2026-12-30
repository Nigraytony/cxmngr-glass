/** The AI included in the plan, as the server describes it (backend-api/utils/aiAllowance.js). */
export interface IncludedAi {
  available: 'yes' | 'trial' | 'no'
  on: boolean
  usedPercent?: number
  resetsAt?: string
}

/** Months are counted in UTC, so the date is shown in UTC too. */
export function includedResetDate(resetsAt?: string): string {
  return resetsAt ? new Date(resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' }) : ''
}
