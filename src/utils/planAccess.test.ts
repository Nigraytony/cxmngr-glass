import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { PLAN_FEATURES, planIncludes, planKeyOf } from './planAccess'

const load = createRequire(import.meta.url)
const plans: any[] = load('../../backend-api/config/plans.js')

describe('planAccess', () => {
  it('matches the server\'s plans', () => {
    expect(PLAN_FEATURES).toEqual(Object.fromEntries(plans.map((p) => [p.key, p.features])))
  })
  it('reads the plan from the tier, whatever the saved features say', () => {
    for (const p of plans) expect(planKeyOf({ subscriptionTier: p.key, subscriptionFeatures: p.features })).toBe(p.key)
    const savedEarlier = { subscriptionTier: 'basic', subscriptionFeatures: { issues: true, spaces: false, templates: false, activities: false } }
    expect(planIncludes(savedEarlier, 'activities')).toBe(true)
    expect(planIncludes(savedEarlier, 'tasks')).toBe(false)
  })
  it('recognises old projects whose tier was never updated', () => {
    expect(planKeyOf({ subscriptionTier: 'basic', subscriptionFeatures: { tasks: true, templates: true, spaces: true } })).toBe('premium')
    expect(planKeyOf({ subscriptionTier: 'basic', subscriptionFeatures: { spaces: true, activities: true, templates: false } })).toBe('standard')
  })
  it('hides nothing every plan has while the project is loading', () => {
    expect(planKeyOf(null)).toBe('')
    expect(planKeyOf({ name: 'P' })).toBe('')
    expect(planIncludes(null, 'activities')).toBe(true)
  })
})
