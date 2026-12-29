/** The signed-in person's place in a project. The API decides; this is for what to show. */
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase()

/** The person's entry in the project's team, or null. */
export function findTeamMember(project: any, user: any): any | null {
  const team: any[] = Array.isArray(project?.team) ? project.team : []
  const id = norm(user?._id || user?.id)
  const email = norm(user?.email)
  return team.find((m) => {
    const memberId = norm(m?._id || m?.id)
    return (id && memberId === id) || (email && norm(m?.email) === email)
  }) || null
}

/** Project admins, CxAs and the app's own administrators may do everything. */
export function isProjectLead(project: any, user: any): boolean {
  return ['globaladmin', 'superadmin'].includes(norm(user?.role)) ||
    ['admin', 'cxa'].includes(norm(findTeamMember(project, user)?.role))
}

export function canInProject(project: any, user: any, permission: string): boolean {
  if (isProjectLead(project, user)) return true
  const permissions = findTeamMember(project, user)?.permissions
  return Array.isArray(permissions) && permissions.includes(permission)
}

/** Who may see and change the subscription. A CxA is not one of them unless made its billing admin. */
export function canManageProjectBilling(project: any, user: any): boolean {
  if (!project || !user) return false
  if (['globaladmin', 'superadmin'].includes(user.role)) return true
  const id = norm(user._id || user.id)
  if (id && norm(project.billingAdminUserId) === id) return true
  return ['admin', 'globaladmin'].includes(findTeamMember(project, user)?.role)
}
