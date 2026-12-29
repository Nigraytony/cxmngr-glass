import { describe, expect, it } from 'vitest'
import { canInProject, canManageProjectBilling } from '../../src/utils/projectRole'

const user = { _id: 'u1', email: 'max@example.com', role: 'user' }
const project = (role: string, extra = {}) => ({ team: [{ _id: 'u1', role, permissions: ['projects.update'] }], ...extra })

describe('what to show in Project Settings', () => {
  it('shows billing to project admins, the billing admin and app administrators only', () => {
    expect(canManageProjectBilling(project('admin'), user)).toBe(true)
    expect(canManageProjectBilling(project('CxA'), user)).toBe(false)
    expect(canManageProjectBilling(project('Contractor'), user)).toBe(false)
    expect(canManageProjectBilling(project('CxA', { billingAdminUserId: 'u1' }), user)).toBe(true)
    expect(canManageProjectBilling(project('Contractor'), { ...user, role: 'globaladmin' })).toBe(true)
    expect(canManageProjectBilling(null, user)).toBe(false)
    expect(canManageProjectBilling({ team: [] }, {})).toBe(false)
  })

  it('follows the permissions a role was given', () => {
    expect(canInProject(project('Contractor'), user, 'projects.update')).toBe(true)
    expect(canInProject(project('Contractor'), user, 'projects.users.manage')).toBe(false)
    expect(canInProject(project('CxA'), user, 'projects.users.manage')).toBe(true)
  })
})
