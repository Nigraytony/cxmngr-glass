import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cellValue, ENTITY_COLUMNS } from './columns'

const get = vi.hoisted(() => vi.fn())
vi.mock('../../utils/http', () => ({ default: { get } }))
import { fetchEntityRows } from './fetchRows'

const cell = (entity: string, key: string, row: any) => cellValue(ENTITY_COLUMNS[entity].find((c) => c.key === key)!, row)

describe('report columns', () => {
  it('shows the counts the lists send instead of 0', () => {
    const eq = { _id: 'e1', checklistsCount: 3, fptCount: 9, openIssuesCount: 2, issuesCount: 5 }
    expect(['checklists', 'functionalTests', 'issues'].map((k) => cell('equipment', k, eq))).toEqual(['3', '9', '2'])
    expect(cell('activities', 'issuesCount', { issuesCount: 17 })).toBe('17')
    expect(cell('activities', 'equipmentCount', { equipmentCount: 19 })).toBe('19')
    const t = { checklistsCount: 4, functionalTestsCount: 6 }
    expect([cell('templates', 'checklists', t), cell('templates', 'functionalTests', t)]).toEqual(['4', '6'])
  })

  it('counts full records too, and never prints 0 for a count it does not have', () => {
    expect(cell('equipment', 'checklists', { checklists: [1, 2] })).toBe('2')
    expect(cell('equipment', 'checklists', { checklistsCount: 0 })).toBe('0')
    for (const k of ['checklists', 'functionalTests', 'issues']) expect(cell('equipment', k, { _id: 'e1' })).toBe('')
  })

  it('does not move dates to the day before', () => {
    expect(cell('activities', 'startDate', { startDate: '2026-11-05T00:00:00.000Z' })).toBe('11/5/2026')
    expect(cell('activities', 'endDate', { endDate: '2026-11-06T00:00:00.000Z' })).toBe('11/6/2026')
    for (const k of ['dateFound', 'dueDate', 'closedDate']) expect(cell('issues', k, { [k]: '2026-10-15' })).toBe('10/15/2026')
  })

  it('finds the manufacturer under either name', () => {
    expect(cell('equipment', 'manufacturer', { attributes: [{ key: 'Make', value: 'Trane' }] })).toBe('Trane')
    expect(cell('equipment', 'model', { attributes: [{ key: 'model', value: 'X1' }] })).toBe('X1')
  })
})

describe('fetchEntityRows', () => {
  beforeEach(() => { get.mockReset(); get.mockResolvedValue({ data: [{ _id: 'x' }] }) })

  it('asks for systems where the server has them', async () => {
    expect((await fetchEntityRows('systems', 'p1')).rows).toHaveLength(1)
    expect(get.mock.calls[0][0]).toBe('/api/systems/project/p1')
  })

  it('asks for the details that list pages leave out', async () => {
    for (const e of ['equipment', 'templates'] as const) await fetchEntityRows(e, 'p1')
    expect(get.mock.calls.map((c) => c[1].params.includeDetails)).toEqual([1, 1])
  })

  it('reports a failure instead of returning no rows', async () => {
    get.mockRejectedValue(new Error('down'))
    await expect(fetchEntityRows('oprItems', 'p1')).rejects.toThrow('down')
  })
})
