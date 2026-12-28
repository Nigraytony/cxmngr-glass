import http from './http'

export interface ChecklistProgress { answered: number; total: number; pct: number }

/** Answered checklist questions across a project's equipment and systems. */
export async function fetchChecklistProgress(projectId: string): Promise<ChecklistProgress> {
  const parts = await Promise.all([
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
