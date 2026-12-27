// Charts a custom report can include. They count the same rows as the
// report's tables, so a chart and a table never disagree.
import http from '../../utils/http'
import { dateOnlyToLocal } from '../core/dates'
import { taskAssignee } from './columns'
import type { EntityRowsResult } from './fetchRows'

export type AnalyticsEntity = 'issues' | 'equipment' | 'activities' | 'tasks'
export const ANALYTICS_ENTITIES: AnalyticsEntity[] = ['issues', 'equipment', 'activities', 'tasks']

export type ChartBar = { label: string; value: number }
/** A number is the slice's place in the theme's slice colors. */
export type ChartPart = ChartBar & { tone: 'good' | 'bad' | 'main' | 'rest' | 'other' | number }

export type ChartType = 'bar' | 'column' | 'line' | 'donut' | 'segments'
export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  bar: 'Bars', column: 'Columns', line: 'Line', donut: 'Donut', segments: 'Segmented bar',
}

export type Chart =
  | { type: 'bar' | 'column' | 'line'; title: string; bars: ChartBar[]; note?: string }
  | { type: 'donut' | 'segments'; title: string; parts: ChartPart[]; headline: string }
  | { type: 'failed'; title: string }

/** What a chart counts, before it takes a form. `bars` are all of them. */
type ChartData = { bars: ChartBar[]; note?: string } | { parts: ChartPart[]; headline: string }

export interface ChartDef {
  key: string
  label: string
  /** The forms that suit this data; the first is used unless another is picked. */
  types: ChartType[]
  /** Included when a section is first added (true when omitted). */
  enabled?: boolean
  /** Uses the equipment progress totals as well as the rows. */
  progress?: boolean
  build: (data: EntityRowsResult, progress?: any) => ChartData
}

// Parts of one whole, a ranking of many, an amount per item, and time.
const SHARE: ChartType[] = ['donut', 'segments', 'bar', 'column']
const RANKING: ChartType[] = ['bar', 'column', 'donut', 'segments']
const AMOUNT: ChartType[] = ['bar', 'column']
const TIME: ChartType[] = ['column', 'line', 'bar']

const MAX_BARS = 10
const MAX_SLICES = 5

const largest = (bars: ChartBar[]): ChartData => ({
  bars: bars.filter((b) => b.value > 0).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, undefined, { numeric: true })),
})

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

const PRIORITIES = ['critical', 'high', 'medium', 'low']
const byPriority: ChartDef['build'] = (data) => {
  const { bars } = by((r) => r.priority || r.severity)(data) as { bars: ChartBar[] }
  const rank = (b: ChartBar) => (PRIORITIES.indexOf(b.label.toLowerCase()) + 1) || PRIORITIES.length + 1
  return { bars: bars.sort((a, b) => rank(a) - rank(b)) }
}

/** Up to the latest 12 months, oldest first, including the months with none. */
const byMonth = (date: (r: any) => any): ChartDef['build'] => ({ rows }) => {
  const months = new Map<number, number>()
  for (const r of rows) {
    const d = dateOnlyToLocal(date(r))
    if (!d) continue
    const month = d.getFullYear() * 12 + d.getMonth()
    months.set(month, (months.get(month) || 0) + 1)
  }
  if (!months.size) return { bars: [] }
  const last = Math.max(...months.keys())
  const first = Math.min(...months.keys())
  const from = Math.max(first, last - 11)
  return {
    bars: Array.from({ length: last - from + 1 }, (_, i) => ({
      label: new Date(Math.floor((from + i) / 12), (from + i) % 12, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
      value: months.get(from + i) || 0,
    })),
    note: from > first ? 'The latest 12 months' : undefined,
  }
}

const count = (n: any) => Number(n || 0)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const COMPLETION = ['0%', '1-24%', '25-49%', '50-74%', '75-99%', '100%']
const completionBucket = (p: number) => COMPLETION[p >= 100 ? 5 : p <= 0 ? 0 : 1 + Math.min(3, Math.floor(p / 25))]

export const ANALYTICS_CHARTS: Record<AnalyticsEntity, ChartDef[]> = {
  issues: [
    { key: 'status', label: 'Issues by status', types: SHARE, build: by((r) => r.status) },
    { key: 'priority', label: 'Issues by priority', types: ['segments', 'donut', 'bar', 'column'], build: byPriority },
    { key: 'type', label: 'Issues by type', types: SHARE, build: by((r) => r.type) },
    { key: 'system', label: 'Issues by system', types: RANKING, build: by((r) => r.system) },
    { key: 'assignedTo', label: 'Issues by responsible party', types: RANKING, enabled: false, build: by((r) => r.assignedTo || r.responsible_person) },
    { key: 'location', label: 'Issues by location', types: RANKING, enabled: false, build: by((r) => r.location) },
    { key: 'month', label: 'Issues found by month', types: ['line', 'column', 'bar'], enabled: false, build: byMonth((r) => r.dateFound || r.createdAt) },
  ],
  equipment: [
    {
      key: 'checklistProgress',
      label: 'Checklist progress',
      types: ['donut', 'segments'],
      progress: true,
      build: (_data, p) => {
        const total = count(p?.checklistProgress?.totalQuestions)
        const done = count(p?.checklistProgress?.answeredQuestions)
        return {
          headline: total ? `${Math.round((done / total) * 100)}% of ${plural(total, 'checklist item')} answered` : '',
          parts: [{ label: 'Answered', value: done, tone: 'main' }, { label: 'Not answered', value: total - done, tone: 'rest' }],
        }
      },
    },
    {
      key: 'fptResults',
      label: 'Functional test results',
      types: ['segments', 'donut'],
      progress: true,
      build: (_data, p) => {
        const f = p?.fptProgress || {}
        const total = count(f.totalTests); const done = count(f.doneTests); const pass = count(f.passTests); const fail = count(f.failTests)
        return {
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
    { key: 'status', label: 'Equipment by status', types: SHARE, build: by((r) => r.status) },
    { key: 'system', label: 'Equipment by system', types: RANKING, build: by((r) => r.system) },
    { key: 'checklists', label: 'Checklists by system', types: AMOUNT, build: by((r) => r.system, (r) => count(r.checklistsCount)) },
    { key: 'fpts', label: 'Functional tests by system', types: AMOUNT, build: by((r) => r.system, (r) => count(r.fptCount)) },
    { key: 'openIssues', label: 'Open issues by equipment', types: AMOUNT, build: by((r) => r.tag || r.title, (r) => count(r.openIssuesCount)) },
    { key: 'type', label: 'Equipment by type', types: SHARE, enabled: false, build: by((r) => r.type) },
  ],
  activities: [
    { key: 'type', label: 'Activities by type', types: SHARE, build: by((r) => r.type) },
    { key: 'status', label: 'Activities by status', types: ['segments', 'donut', 'bar', 'column'], build: by((r) => { const s = String(r.status || 'draft'); return s[0].toUpperCase() + s.slice(1) }) },
    { key: 'month', label: 'Activities by month', types: TIME, build: byMonth((r) => r.startDate) },
    { key: 'issues', label: 'Issues by activity', types: AMOUNT, build: by((r) => r.name, (r) => count(r.issuesCount)) },
    { key: 'location', label: 'Activities by location', types: RANKING, enabled: false, build: by((r) => r.location) },
  ],
  tasks: [
    { key: 'status', label: 'Tasks by status', types: SHARE, build: by((r) => r.status) },
    {
      key: 'completion',
      label: 'Tasks by percent complete',
      types: ['column', 'bar', 'donut', 'segments'],
      build: ({ rows }) => ({
        bars: COMPLETION.map((label) => ({ label, value: rows.filter((r) => completionBucket(count(r.percentComplete)) === label).length })).filter((b) => b.value),
      }),
    },
    { key: 'assignee', label: 'Tasks by assignee', types: RANKING, build: by((r, ctx) => taskAssignee(r, ctx) || 'Not assigned') },
    { key: 'month', label: 'Tasks finishing by month', types: TIME, enabled: false, build: byMonth((r) => r.end) },
  ],
}

export const defaultCharts = (entity: AnalyticsEntity): string[] => ANALYTICS_CHARTS[entity].filter((c) => c.enabled !== false).map((c) => c.key)

/** The form a chart is drawn in: the picked one when it suits the data. */
export const chartType = (def: ChartDef, picked?: string): ChartType =>
  def.types.includes(picked as ChartType) ? picked as ChartType : def.types[0]

/** The largest as slices, the others together as "Other". */
function slices(bars: ChartBar[]): ChartPart[] {
  const own = bars.filter((b) => b.value > 0)
  const shown = own.length > MAX_SLICES + 1 ? own.slice(0, MAX_SLICES) : own
  const rest = own.slice(shown.length)
  return [
    ...shown.map((b, i) => ({ ...b, tone: i < MAX_SLICES ? i : 'other' as const })),
    ...(rest.length ? [{ label: `${rest.length} others`, value: rest.reduce((a, b) => a + b.value, 0), tone: 'other' as const }] : []),
  ]
}

function shape(def: ChartDef, data: ChartData, type: ChartType): Chart {
  const title = def.label
  if (type === 'donut' || type === 'segments') {
    if ('parts' in data) return { type, title, ...data }
    const total = data.bars.reduce((a, b) => a + b.value, 0)
    // A donut already shows its total in the middle.
    return { type, title, parts: slices(data.bars), headline: total && type === 'segments' ? `${total.toLocaleString('en-US')} in total` : '' }
  }
  const { bars, note } = data as { bars: ChartBar[]; note?: string }
  // A line needs two points.
  if (type === 'line' && bars.length < 2) type = 'column'
  // Months are never cut: there are 12 at most and their order matters.
  if (note || TIME.every((t) => def.types.includes(t))) return { type, title, bars, note }
  return { type, title, bars: bars.slice(0, MAX_BARS), note: bars.length > MAX_BARS ? `The ${MAX_BARS} largest of ${bars.length}` : undefined }
}

/** Build the chosen charts, in catalog order. `types` holds picked forms by chart key. */
export function buildCharts(entity: AnalyticsEntity, keys: string[], data: EntityRowsResult, progress?: any, types: Record<string, string> = {}): Chart[] {
  return (ANALYTICS_CHARTS[entity] || [])
    .filter((c) => keys.includes(c.key))
    .map((c) => (c.progress && !progress
      ? { type: 'failed', title: c.label }
      : shape(c, c.build(data, progress), chartType(c, types[c.key]))))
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
