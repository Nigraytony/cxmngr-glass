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

/**
 * Photos of a piece of equipment or a system: whoever may edit the record, and
 * whoever answers a checklist on it (backend-api/utils/photoAccess.js).
 */
export interface PhotoAccess {
  canAdd: boolean
  /** Also change and remove photos that others added. */
  canManage: boolean
}

export function photoAccess(project: any, user: any, kind: 'equipment' | 'systems', checklists: any[]): PhotoAccess {
  const canManage = canInProject(project, user, `${kind}.update`)
  const access = checklistAccess(project, user, `${kind}.checklists.update`)
  return { canManage, canAdd: canManage || access.canEdit || checklists.some((s) => canAnswerChecklist(access, s)) }
}

/** Photos of an issue or activity: whoever may edit it, and everyone on the team who can open it. */
export function sharedPhotoAccess(project: any, user: any, kind: 'issues' | 'activities'): PhotoAccess {
  const canManage = canInProject(project, user, `${kind}.update`)
  return { canManage, canAdd: canManage || Boolean(findTeamMember(project, user)) }
}

/** `addedBy` is the id stored with the photo. */
export function canChangePhoto(access: PhotoAccess, user: any, addedBy: unknown): boolean {
  const me = String(user?._id || user?.id || '')
  return access.canManage || Boolean(access.canAdd && me && String(addedBy || '') === me)
}
