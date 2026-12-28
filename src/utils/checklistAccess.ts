/**
 * What the signed-in person may do with checklists. The API enforces the same
 * rules (backend-api/utils/checklistAccess.js).
 */
export interface ChecklistAccess {
  /** Add, change, reorder and remove checklists. */
  canEdit: boolean
  /** Record the CxA's response to an answer. */
  isCxA: boolean
  /** Their role in the project, e.g. "Mechanical Contractor". */
  role: string
}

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

/** `permission` is the one that allows editing checklists on this kind of record. */
export function checklistAccess(project: any, user: any, permission: string): ChecklistAccess {
  const member = findTeamMember(project, user)
  const isCxA = ['globaladmin', 'superadmin'].includes(norm(user?.role)) || ['admin', 'cxa'].includes(norm(member?.role))
  const permissions: unknown[] = Array.isArray(member?.permissions) ? member.permissions : []
  return { canEdit: isCxA || permissions.includes(permission), isCxA, role: String(member?.role || '').trim() }
}

/** A section names the role responsible for it; only that role and the CxA answer it. */
export function canAnswerChecklist(access: ChecklistAccess, section: { responsible?: string | null }): boolean {
  if (access.isCxA) return true
  const responsible = norm(section?.responsible)
  return responsible ? responsible === norm(access.role) : access.canEdit
}
