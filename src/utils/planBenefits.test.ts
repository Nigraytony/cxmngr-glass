import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { planBenefits } from './planBenefits'

const plans: any[] = createRequire(import.meta.url)('../../backend-api/config/plans.js')
const of = (key: string) => planBenefits(plans.find((p) => p.key === key))
const names = (key: string, included: boolean) => of(key).filter((b) => b.included === included).map((b) => b.label)

describe('planBenefits', () => {
  it('lists Basic\'s limits and what it leaves out', () => {
    expect(names('basic', true)).toEqual([
      'Up to 10 team members', 'Up to 250 issues', 'Up to 100 equipment items', 'Up to 50 spaces', 'Up to 100 activities',
      'OPR Items', 'Final Report', 'Custom Reports', 'Templates', 'Documents', 'AI Agent, using your own AI key',
    ])
    expect(names('basic', false)).toEqual(['Tasks', 'Systems', 'Monthly AI allowance, no key needed'])
  })
  it('leaves only the included AI out of Standard, and nothing out of Premium', () => {
    expect(names('standard', false)).toEqual(['Monthly AI allowance, no key needed'])
    expect(names('standard', true)).toContain('Up to 1,000 issues')
    expect(names('premium', false)).toEqual([])
    expect(names('premium', true)).toEqual(expect.arrayContaining(['Up to 200 team members', 'Unlimited issues', 'Monthly AI allowance, no key needed (after any trial)']))
  })
  it('says nothing about a plan it has no details for', () => {
    expect(planBenefits(null)).toEqual([])
    expect(planBenefits({ name: 'Old plan' })).toEqual([])
  })
})
