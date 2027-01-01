import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import http from '../../src/utils/http'
import { fetchChecklistProgress } from '../../src/utils/checklistProgress'
import { db } from '../../src/data/db'
import { setCheckedOutProject, setOnline } from '../../src/data/offlineGate'

const answers = (systems: () => Promise<any>) => vi.spyOn(http, 'get').mockImplementation(((url: string) => (url.includes('/systems/')
  ? systems()
  : Promise.resolve({ data: { checklistProgress: { answeredQuestions: 3, totalQuestions: 10 } } }))) as any)

describe('checklist progress on the dashboard', () => {
  beforeEach(() => { vi.restoreAllMocks() })

  it('counts equipment and systems together', async () => {
    answers(async () => ({ data: { answeredQuestions: 5, totalQuestions: 6 } }))
    expect(await fetchChecklistProgress('p1')).toEqual({ answered: 8, total: 16, pct: 50 })
  })
  it('counts equipment alone when the plan has no systems', async () => {
    answers(() => Promise.reject({ response: { status: 403 } }))
    expect(await fetchChecklistProgress('p1')).toEqual({ answered: 3, total: 10, pct: 30 })
  })
  it('gives no partial number when systems fail to load', async () => {
    answers(() => Promise.reject({ response: { status: 500 } }))
    await expect(fetchChecklistProgress('p1')).rejects.toBeTruthy()
  })
  it('counts the local copy offline, by the same rule as the server', async () => {
    const get = vi.spyOn(http, 'get')
    const ask = (...questions: any[]) => [{ questions }]
    await db.equipment.put({ _id: 'e1', projectId: 'p1', checklists: ask({ answer: 'yes' }, { answer: '' }, { answer: null, done: true }) })
    await db.systems.put({ _id: 's1', projectId: 'p1', checklists: ask({ is_complete: true }, {}) })
    await db.systems.put({ _id: 's2', projectId: 'p1' })
    setCheckedOutProject('p1')
    setOnline(false)
    try {
      expect(await fetchChecklistProgress('p1')).toEqual({ answered: 3, total: 5, pct: 60 })
      expect(get).not.toHaveBeenCalled()
    } finally {
      setOnline(true)
      setCheckedOutProject(null)
    }
  })
})
