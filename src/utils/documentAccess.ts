import { computed } from 'vue'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { canInProject } from './projectRole'

/**
 * What the signed-in person may do with the current project's documents, besides
 * viewing them, which everyone on the team may. The API decides
 * (backend-api/routes/projectDocs.js).
 */
export function useDocumentAccess() {
  const auth = useAuthStore()
  const projects = useProjectStore()
  const can = (permission: string) => computed(() => canInProject(projects.currentProject, auth.user, permission))
  return {
    canAdd: can('documents.create'),
    canChange: can('documents.update'),
    canDelete: can('documents.delete'),
  }
}
