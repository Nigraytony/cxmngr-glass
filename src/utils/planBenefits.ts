// What a plan includes, in words, from the server's plan definitions
// (GET /api/plans, backend-api/config/plans.js).
export interface PlanBenefit { label: string; included: boolean }

// Plans without a cap carry a very large number instead.
const UNLIMITED = 100000
const AMOUNTS: [string, string][] = [
  ['team', 'team members'],
  ['issues', 'issues'],
  ['equipment', 'equipment items'],
  ['spaces', 'spaces'],
  ['activities', 'activities'],
]
// No plan leaves these out, so the plan definitions don't mention them.
const ALWAYS = ['OPR Items', 'Final Report', 'Custom Reports']
const TOOLS: [string, string][] = [
  ['templates', 'Templates'],
  ['documents', 'Documents'],
  ['tasks', 'Tasks'],
  ['systems', 'Systems'],
  ['ai', 'AI Agent, using your own AI key'],
]

export function planBenefits(plan: any): PlanBenefit[] {
  if (!plan?.features || !plan?.limits) return []
  const amounts = AMOUNTS.map(([key, noun]) => {
    const limit = Number(plan.limits[key]) || 0
    return { label: limit >= UNLIMITED ? `Unlimited ${noun}` : `Up to ${limit.toLocaleString('en-US')} ${noun}`, included: limit > 0 }
  })
  const tools = TOOLS.map(([key, label]) => ({ label, included: plan.features[key] === true }))
  const always = ALWAYS.map((label) => ({ label, included: true }))
  const allowance = plan.includedAi === true
  const aiLabel = 'Monthly AI allowance, no key needed'
  return [...amounts, ...always, ...tools, { label: allowance ? `${aiLabel} (after any trial)` : aiLabel, included: allowance }]
}
