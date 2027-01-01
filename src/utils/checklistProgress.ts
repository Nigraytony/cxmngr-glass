import http from './http'
import { db } from '../data/db'
import { useLocal } from '../data/offlineGate'

export interface ChecklistProgress { answered: number; total: number; pct: number }

// Same rule as backend-api/utils/checklistProgress.js.
const isAnswered = (q: any) => q?.done === true || q?.is_complete === true || (q?.answer != null && q.answer !== '')

async function countLocally(projectId: string) {
  const inProject = (t: any) => t.where('projectId').equals(projectId).toArray()
  const records = (await Promise.all([inProject(db.equipment), inProject(db.systems)])).flat()
  const questions = records.flatMap((r) => r.checklists || []).flatMap((c: any) => c?.questions || []).filter((q: any) => q != null)
  return [{ answeredQuestions: questions.filter(isAnswered).length, totalQuestions: questions.length }]
}

/** Answered checklist questions across a project's equipment and systems. */
export async function fetchChecklistProgress(projectId: string): Promise<ChecklistProgress> {
  const parts: any[] = useLocal(projectId) ? await countLocally(projectId) : await Promise.all([
    http.get('/api/equipment/analytics', { params: { projectId } }).then((r) => r.data?.checklistProgress),
    // Not every plan includes systems.
    http.get(`/api/systems/project/${projectId}/checklist-progress`).then((r) => r.data, (e) => {
      if (e?.response?.status === 403) return null
      throw e
    }),
  ])
  const sum = (key: string) => parts.reduce((n, p) => n + (Number(p?.[key]) || 0), 0)
  const answered = sum('answeredQuestions')
  const total = sum('totalQuestions')
  return { answered, total, pct: total ? Math.round((answered / total) * 100) : 0 }
}
