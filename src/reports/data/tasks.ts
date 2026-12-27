// Project tasks as the Tasks page shows them: a parent's dates, duration,
// percent, status and cost come from its subtasks (by WBS number).

const segments = (wbs: any): number[] => (wbs ? String(wbs).split('.').map((s) => parseInt(s, 10) || 0) : [])
const amount = (v: any): number => (Number.isFinite(Number(v)) ? Number(v) : 0)

export const TASK_EXPENSES: Array<{ key: string; label: string }> = [
  { key: 'labor', label: 'Labor' },
  { key: 'airfare', label: 'Airfare' },
  { key: 'hotel', label: 'Hotel' },
  { key: 'rentalCar', label: 'Rental car' },
  { key: 'food', label: 'Food' },
  { key: 'mileage', label: 'Mileage' },
  { key: 'other1', label: 'Other 1' },
  { key: 'other2', label: 'Other 2' },
]

/** "1.0" is the parent of "1.1"; "1.1" is the parent of "1.1.1". */
function childrenOf(parent: any, tasks: any[]): any[] {
  const own = segments(parent?.wbs)
  if (!own.length) return []
  const placeholder = own[own.length - 1] === 0
  const prefix = placeholder ? own.slice(0, -1) : own
  const depth = prefix.length + 1
  return tasks.filter((t) => {
    if (t === parent || String(t?.wbs || '') === String(parent.wbs)) return false
    const s = segments(t?.wbs)
    return s.length === depth && prefix.every((n, i) => s[i] === n)
  })
}

function ownCost(t: any, billRate: number): number | null {
  if (t.autoCost !== false && t.duration != null && Number.isFinite(Number(t.duration))) {
    const expenses = TASK_EXPENSES.reduce((sum, e) => sum + amount(t.expenses?.[e.key]), 0)
    return Number((Number(t.duration) * billRate + expenses).toFixed(2))
  }
  return t.cost == null ? null : amount(t.cost)
}

/** The tasks in WBS order, each with rolled-up values and its `subtasks`. */
export function rollUpTasks(all: any[], billRate = 0): any[] {
  const tasks = all.filter((t) => t && t.deleted !== true && String(t.status || '').toLowerCase() !== 'deleted')
  const done = new Map<any, any>()
  const roll = (t: any): any => {
    const known = done.get(t)
    if (known) return known
    const out: any = { ...t, percentComplete: Math.max(0, Math.min(100, Math.round(amount(t.percentComplete)))), totalCost: ownCost(t, billRate), subtasks: [] }
    done.set(t, out) // set first, so odd WBS numbers cannot loop
    const kids = childrenOf(t, tasks).map(roll)
    if (!kids.length) return out
    const known2 = (key: string) => kids.map((k) => k[key]).filter((v) => v != null && v !== '')
    const sum = (key: string) => (known2(key).length ? known2(key).reduce((a, b) => a + Number(b), 0) : null)
    const byDate = (key: string) => known2(key).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
    out.subtasks = kids
    out.percentComplete = Math.round(kids.reduce((a, k) => a + k.percentComplete, 0) / kids.length)
    out.status = out.percentComplete >= 100 ? 'Completed' : out.percentComplete <= 0 ? 'Not Started' : 'In Progress'
    out.duration = sum('duration')
    out.totalCost = sum('totalCost')
    out.start = byDate('start')[0] ?? null
    out.end = byDate('end').pop() ?? null
    return out
  }
  return tasks.map(roll).sort((a, b) => String(a.wbs || '~').localeCompare(String(b.wbs || '~'), undefined, { numeric: true }))
}

export const money = (v: any): string => (v == null || !Number.isFinite(Number(v)) ? '' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
