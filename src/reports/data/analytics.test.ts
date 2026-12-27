import { describe, expect, it } from 'vitest'
import { ANALYTICS_CHARTS, ANALYTICS_ENTITIES, buildCharts, CHART_TYPE_LABELS } from './analytics'
import { drawCharts } from '../core/charts'
import { ReportDoc } from '../core/frame'
import { rollUpTasks } from './tasks'

const chart = (entity: any, key: string, rows: any[], progress?: any, type = '') => buildCharts(entity, [key], { rows, ctx: {} }, progress, { [key]: type })[0] as any

describe('report analytics', () => {
  it('groups rows, largest first, and names the unset ones', () => {
    const rows = [{ status: 'Open' }, { status: 'open' }, { status: 'Closed' }, {}, {}, {}]
    expect(chart('issues', 'status', rows, undefined, 'bar').bars).toEqual([{ label: 'Not set', value: 3 }, { label: 'Open', value: 2 }, { label: 'Closed', value: 1 }])
  })

  it('says so when it shows only the largest', () => {
    const c = chart('equipment', 'openIssues', Array.from({ length: 12 }, (_, i) => ({ tag: `E${i}`, openIssuesCount: i })))
    expect(c.bars.length).toBe(10)
    expect(c.note).toBe('The 10 largest of 11')
  })

  it('keeps months in order, without moving a date to the day before', () => {
    const c = chart('activities', 'month', [{ startDate: '2026-04-01T00:00:00.000Z' }, { startDate: '2026-02-03' }, { startDate: null }])
    expect(c.bars).toEqual([{ label: 'Feb 2026', value: 1 }, { label: 'Mar 2026', value: 0 }, { label: 'Apr 2026', value: 1 }])
  })

  it('splits functional tests by result, and reports progress that could not be loaded', () => {
    const p = { fptProgress: { totalTests: 10, doneTests: 6, passTests: 4, failTests: 1 } }
    const c = chart('equipment', 'fptResults', [], p)
    expect(c.headline).toBe('60% of 10 functional tests performed')
    expect(c.parts.map((x: any) => x.value)).toEqual([4, 1, 1, 4])
    expect(chart('equipment', 'fptResults', [], null)).toEqual({ type: 'failed', title: 'Functional test results' })
  })

  it('groups the smallest slices as others, and keeps the total', () => {
    const rows = Array.from({ length: 8 }, (_, i) => Array.from({ length: i + 1 }, () => ({ status: `S${i}` }))).flat()
    const c = chart('issues', 'status', rows)
    expect(c.type).toBe('donut')
    expect(c.parts.map((p: any) => [p.label, p.value])).toEqual([['S7', 8], ['S6', 7], ['S5', 6], ['S4', 5], ['S3', 4], ['3 others', 6]])
    expect(chart('issues', 'status', rows, undefined, 'segments').headline).toBe('36 in total')
  })

  it('uses a picked type only where it suits the data', () => {
    expect(chart('issues', 'system', [{ system: 'A' }], undefined, 'column').type).toBe('column')
    expect(chart('activities', 'month', [{ startDate: '2026-02-03' }], undefined, 'line').type).toBe('column')
    expect(chart('equipment', 'openIssues', [{ tag: 'A', openIssuesCount: 1 }], undefined, 'donut').type).toBe('bar')
  })

  it('lists priorities from high to low', () => {
    const c = chart('issues', 'priority', ['Low', 'Low', 'Medium', 'High'].map((priority) => ({ priority })))
    expect(c.parts.map((p: any) => p.label)).toEqual(['High', 'Medium', 'Low'])
  })

  it('draws every chart in every type it offers', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ status: `Status number ${i % 9}`, type: 'T', priority: 'High', system: `A long system name, number ${i % 12}`, tag: `E${i}`, name: `Visit ${i}`, location: 'L', openIssuesCount: i, issuesCount: i, checklistsCount: 1, fptCount: 2, percentComplete: i * 3, startDate: `2025-${String((i % 12) + 1).padStart(2, '0')}-10`, dateFound: '2026-01-02', end: '2026-01-02' }))
    const progress = { checklistProgress: { totalQuestions: 9, answeredQuestions: 4 }, fptProgress: { totalTests: 4, doneTests: 2, passTests: 1, failTests: 1 } }
    const rd = await ReportDoc.create({ title: 'T' } as any)
    for (const e of ANALYTICS_ENTITIES) {
      for (const type of Object.keys(CHART_TYPE_LABELS)) {
        for (const data of [rows, rows.slice(0, 1), []]) {
          drawCharts(rd, buildCharts(e, ANALYTICS_CHARTS[e].map((c) => c.key), { rows: data, ctx: {} }, progress, Object.fromEntries(ANALYTICS_CHARTS[e].map((c) => [c.key, type]))))
        }
      }
    }
    expect(rd.output().byteLength).toBeGreaterThan(1000)
  })

  it('draws every chart from an empty project', () => {
    for (const e of ANALYTICS_ENTITIES) {
      expect(buildCharts(e, ANALYTICS_CHARTS[e].map((c) => c.key), { rows: [], ctx: {} }, {}).length).toBe(ANALYTICS_CHARTS[e].length)
    }
  })
})

describe('rollUpTasks', () => {
  it('gives a parent the dates, duration, percent, status and cost of its subtasks', () => {
    const rows = rollUpTasks([
      { _id: 'c', wbs: '1.10', name: 'C', percentComplete: 0, start: '2026-03-01', end: '2026-03-09', duration: 3, expenses: { hotel: 50 } },
      { _id: 'p', wbs: '1.0', name: 'P', percentComplete: 0, status: 'Pending' },
      { _id: 'b', wbs: '1.2', name: 'B', percentComplete: 100, start: '2026-02-01', end: '2026-02-05', duration: 2, autoCost: false, cost: 7 },
      { _id: 'x', wbs: '1.3', name: 'X', deleted: true },
    ], 10)
    expect(rows.map((r) => r.wbs)).toEqual(['1.0', '1.2', '1.10'])
    expect(rows[0]).toMatchObject({ percentComplete: 50, status: 'In Progress', start: '2026-02-01', end: '2026-03-09', duration: 5, totalCost: 87 })
    expect(rows[0].subtasks.length).toBe(2)
  })
})
