import { canInProject, findTeamMember, isProjectLead } from './projectRole'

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

/** `permission` is the one that allows editing checklists on this kind of record. */
export function checklistAccess(project: any, user: any, permission: string): ChecklistAccess {
  return {
    canEdit: canInProject(project, user, permission),
    isCxA: isProjectLead(project, user),
    role: String(findTeamMember(project, user)?.role || '').trim(),
  }
}

/** A section names the role responsible for it; only that role and the CxA answer it. */
export function canAnswerChecklist(access: ChecklistAccess, section: { responsible?: string | null }): boolean {
  if (access.isCxA) return true
  const responsible = norm(section?.responsible)
  return responsible ? responsible === norm(access.role) : access.canEdit
}
