// Which features a project's plan has. The server decides (backend-api
// config/plans.js and middleware/planGuard.js); this copy only says what to
// show. planAccess.test.ts fails when the two differ.
export type PlanKey = 'basic' | 'standard' | 'premium'

const BASIC = {
  issues: true,
  equipment: true,
  systems: false,
  spaces: true,
  templates: true,
  documents: true,
  activities: true,
  tasks: false,
  ai: true,
}
const ALL = { ...BASIC, systems: true, tasks: true }

export const PLAN_FEATURES: Record<PlanKey, Record<string, boolean>> = { basic: BASIC, standard: ALL, premium: ALL }

/** The project's plan, or '' when nothing is known about it yet. */
export function planKeyOf(project: any): PlanKey | '' {
  if (!project) return ''
  const tier = String(project.subscriptionTier || project.subscription || '').toLowerCase()
  if (tier.includes('premium')) return 'premium'
  if (tier.includes('standard')) return 'standard'
  // Old projects can still say "basic" while their saved features are from a
  // higher plan. Basic itself never has tasks, and has templates with spaces.
  const f = project.subscriptionFeatures || {}
  if (f.tasks === true) return 'premium'
  if (f.spaces === true && f.templates !== true) return 'standard'
  return tier.includes('basic') || project.subscriptionFeatures ? 'basic' : ''
}

/** Whether the project's plan has a feature; what every plan has while the plan isn't known. */
export function planIncludes(project: any, feature: string): boolean {
  return PLAN_FEATURES[planKeyOf(project) || 'basic'][feature.toLowerCase()] === true
}
