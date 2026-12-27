// Charts a custom report can include. They count the same rows as the
// report's tables, so a chart and a table never disagree.
import http from '../../utils/http'
import { dateOnlyToLocal } from '../core/dates'
import { taskAssignee } from './columns'
import type { EntityRowsResult } from './fetchRows'

export type AnalyticsEntity = 'issues' | 'equipment' | 'activities' | 'tasks'
export const ANALYTICS_ENTITIES: AnalyticsEntity[] = ['issues', 'equipment', 'activities', 'tasks']

export type ChartBar = { label: string; value: number }
export type ChartPart = ChartBar & { tone: 'good' | 'bad' | 'main' | 'rest' }
export type Chart =
  | { kind: 'bars'; title: string; bars: ChartBar[]; note?: string }
  | { kind: 'parts'; title: string; parts: ChartPart[]; headline: string }
  | { kind: 'failed'; title: string }

export interface ChartDef {
  key: string
  label: string
  /** Included when a section is first added (true when omitted). */
  enabled?: boolean
  /** Uses the equipment progress totals as well as the rows. */
  progress?: boolean
  build: (data: EntityRowsResult, progress?: any) => Omit<Extract<Chart, { kind: 'bars' }>, 'title'> | Omit<Extract<Chart, { kind: 'parts' }>, 'title'>
}

const MAX_BARS = 10

function largest(bars: ChartBar[]) {
  const sorted = bars.filter((b) => b.value > 0).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, undefined, { numeric: true }))
  return { kind: 'bars' as const, bars: sorted.slice(0, MAX_BARS), note: sorted.length > MAX_BARS ? `The ${MAX_BARS} largest of ${sorted.length}` : undefined }
}

function group(rows: any[], label: (r: any) => any, amount: (r: any) => number = () => 1): ChartBar[] {
  const sums = new Map<string, ChartBar>()
  for (const r of rows) {
    const name = String(label(r) ?? '').trim() || 'Not set'
    const key = name.toLowerCase()
    const bar = sums.get(key) || { label: name, value: 0 }
    bar.value += amount(r)
    sums.set(key, bar)
  }
  return [...sums.values()]
}

const by = (label: (r: any, ctx: any) => any, amount?: (r: any) => number): ChartDef['build'] =>
  ({ rows, ctx }) => largest(group(rows, (r) => label(r, ctx), amount))

/** The latest 12 months that have any, oldest first. */
const byMonth = (date: (r: any) => any): ChartDef['build'] => ({ rows }) => {
  const months = new Map<string, number>()
  for (const r of rows) {
    const d = dateOnlyToLocal(date(r))
    if (!d) continue
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    months.set(key, (months.get(key) || 0) + 1)
  }
  const keys = [...months.keys()].sort()
  return {
    kind: 'bars',
    bars: keys.slice(-12).map((k) => ({
      label: new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
      value: months.get(k)!,
    })),
    note: keys.length > 12 ? 'The latest 12 months' : undefined,
  }
}

const count = (n: any) => Number(n || 0)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const COMPLETION = ['0%', '1-24%', '25-49%', '50-74%', '75-99%', '100%']
const completionBucket = (p: number) => COMPLETION[p >= 100 ? 5 : p <= 0 ? 0 : 1 + Math.min(3, Math.floor(p / 25))]

export const ANALYTICS_CHARTS: Record<AnalyticsEntity, ChartDef[]> = {
  issues: [
    { key: 'status', label: 'Issues by status', build: by((r) => r.status) },
    { key: 'priority', label: 'Issues by priority', build: by((r) => r.priority || r.severity) },
    { key: 'type', label: 'Issues by type', build: by((r) => r.type) },
    { key: 'system', label: 'Issues by system', build: by((r) => r.system) },
    { key: 'assignedTo', label: 'Issues by responsible party', enabled: false, build: by((r) => r.assignedTo || r.responsible_person) },
    { key: 'location', label: 'Issues by location', enabled: false, build: by((r) => r.location) },
    { key: 'month', label: 'Issues found by month', enabled: false, build: byMonth((r) => r.dateFound || r.createdAt) },
  ],
  equipment: [
    {
      key: 'checklistProgress',
      label: 'Checklist progress',
      progress: true,
      build: (_data, p) => {
        const total = count(p?.checklistProgress?.totalQuestions)
        const done = count(p?.checklistProgress?.answeredQuestions)
        return {
          kind: 'parts',
          headline: total ? `${Math.round((done / total) * 100)}% of ${plural(total, 'checklist item')} answered` : '',
          parts: [{ label: 'Answered', value: done, tone: 'main' }, { label: 'Not answered', value: total - done, tone: 'rest' }],
        }
      },
    },
    {
      key: 'fptResults',
      label: 'Functional test results',
      progress: true,
      build: (_data, p) => {
        const f = p?.fptProgress || {}
        const total = count(f.totalTests); const done = count(f.doneTests); const pass = count(f.passTests); const fail = count(f.failTests)
        return {
          kind: 'parts',
          headline: total ? `${Math.round((done / total) * 100)}% of ${plural(total, 'functional test')} performed` : '',
          parts: [
            { label: 'Passed', value: pass, tone: 'good' },
            { label: 'Failed', value: fail, tone: 'bad' },
            { label: 'Performed, no result', value: Math.max(0, done - pass - fail), tone: 'main' },
            { label: 'Not performed', value: total - done, tone: 'rest' },
          ],
        }
      },
    },
    { key: 'status', label: 'Equipment by status', build: by((r) => r.status) },
    { key: 'system', label: 'Equipment by system', build: by((r) => r.system) },
    { key: 'checklists', label: 'Checklists by system', build: by((r) => r.system, (r) => count(r.checklistsCount)) },
    { key: 'fpts', label: 'Functional tests by system', build: by((r) => r.system, (r) => count(r.fptCount)) },
    { key: 'openIssues', label: 'Open issues by equipment', build: by((r) => r.tag || r.title, (r) => count(r.openIssuesCount)) },
    { key: 'type', label: 'Equipment by type', enabled: false, build: by((r) => r.type) },
  ],
  activities: [
    { key: 'type', label: 'Activities by type', build: by((r) => r.type) },
    { key: 'status', label: 'Activities by status', build: by((r) => { const s = String(r.status || 'draft'); return s[0].toUpperCase() + s.slice(1) }) },
    { key: 'month', label: 'Activities by month', build: byMonth((r) => r.startDate) },
    { key: 'issues', label: 'Issues by activity', build: by((r) => r.name, (r) => count(r.issuesCount)) },
    { key: 'location', label: 'Activities by location', enabled: false, build: by((r) => r.location) },
  ],
  tasks: [
    { key: 'status', label: 'Tasks by status', build: by((r) => r.status) },
    {
      key: 'completion',
      label: 'Tasks by percent complete',
      build: ({ rows }) => ({
        kind: 'bars',
        bars: COMPLETION.map((label) => ({ label, value: rows.filter((r) => completionBucket(count(r.percentComplete)) === label).length })).filter((b) => b.value),
      }),
    },
    { key: 'assignee', label: 'Tasks by assignee', build: by((r, ctx) => taskAssignee(r, ctx) || 'Not assigned') },
    { key: 'month', label: 'Tasks finishing by month', enabled: false, build: byMonth((r) => r.end) },
  ],
}

export const defaultCharts = (entity: AnalyticsEntity): string[] => ANALYTICS_CHARTS[entity].filter((c) => c.enabled !== false).map((c) => c.key)

/** Build the chosen charts, in catalog order. */
export function buildCharts(entity: AnalyticsEntity, keys: string[], data: EntityRowsResult, progress?: any): Chart[] {
  return (ANALYTICS_CHARTS[entity] || [])
    .filter((c) => keys.includes(c.key))
    .map((c) => (c.progress && !progress ? { kind: 'failed', title: c.label } : { title: c.label, ...c.build(data, progress) } as Chart))
}

export const needsProgress = (entity: string, keys: string[] = []): boolean =>
  (ANALYTICS_CHARTS[entity as AnalyticsEntity] || []).some((c) => c.progress && keys.includes(c.key))

/** Checklist and test totals for the project; null when they can't be loaded. */
export async function fetchEquipmentProgress(projectId: string): Promise<any | null> {
  try {
    return (await http.get('/api/equipment/analytics', { params: { projectId } })).data
  } catch (e) {
    return null
  }
}
