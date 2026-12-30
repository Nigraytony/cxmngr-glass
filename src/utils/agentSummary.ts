// Turns the list of steps the Agent ran into the short summary shown under a
// reply: one line saying what changed, one link per record, and any failures.

export interface AgentStepTarget {
  id: string
  name: string
  link: string | null
}

// Built by backend-api/utils/agentSteps.js.
export interface AgentStep {
  tool: string
  label: string
  kind: 'change' | 'read'
  success: boolean
  recordType: string
  detail: string
  name: string
  count: number | null
  error: string
  targets: AgentStepTarget[]
}

type Action = 'created' | 'updated' | 'deleted'

export interface AgentSummary {
  headline: string
  detail: string
  records: AgentStepTarget[]
  failures: AgentStep[]
  steps: AgentStep[]
}

const RECORD_WORDS: Record<string, [string, string]> = {
  task: ['task', 'tasks'],
  activity: ['activity', 'activities'],
  equipment: ['equipment item', 'equipment items'],
  issue: ['issue', 'issues'],
  space: ['space', 'spaces'],
  template: ['template', 'templates'],
  system: ['system', 'systems'],
}

const CONTENT_WORDS: Record<string, [string, string]> = {
  add_checklist_section: ['checklist section added', 'checklist sections added'],
  update_checklist_section: ['checklist section edit', 'checklist section edits'],
  remove_checklist_section: ['checklist section removed', 'checklist sections removed'],
  add_functional_test: ['functional test added', 'functional tests added'],
  update_functional_test: ['functional test edit', 'functional test edits'],
  remove_functional_test: ['functional test removed', 'functional tests removed'],
  upsert_components: ['component update', 'component updates'],
  remove_components: ['component removal', 'component removals'],
  set_attributes: ['attribute update', 'attribute updates'],
}

const ACTIONS: Action[] = ['created', 'updated', 'deleted']

function amount(n: number, words: [string, string]) {
  return `${n} ${n === 1 ? words[0] : words[1]}`
}

function actionOf(tool: string): Action {
  if (tool.startsWith('create_')) return 'created'
  if (tool.startsWith('delete_')) return 'deleted'
  return 'updated'
}

function byName(a: AgentStepTarget, b: AgentStepTarget) {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

export function summarizeSteps(steps: AgentStep[] | undefined): AgentSummary | null {
  const all = steps || []
  if (!all.length) return null

  // One row per record, however many steps touched it. A record created and
  // then filled in counts as created; a deleted one always counts as deleted.
  const records = new Map<string, { target: AgentStepTarget; type: string; action: Action }>()
  const content = new Map<string, number>()
  for (const s of all) {
    if (!s.success || s.kind !== 'change') continue
    if (CONTENT_WORDS[s.tool]) content.set(s.tool, (content.get(s.tool) || 0) + 1)
    const action = actionOf(s.tool)
    for (const t of s.targets) {
      const seen = records.get(t.id)
      if (!seen) records.set(t.id, { target: t, type: s.recordType, action })
      else if (action === 'deleted') records.set(t.id, { target: { ...t, name: t.name || seen.target.name }, type: s.recordType, action })
      else if (!seen.target.name && t.name) seen.target = t
    }
  }

  const rows = [...records.values()]
  const parts: string[] = []
  for (const action of ACTIONS) {
    const counts = new Map<string, number>()
    for (const r of rows) if (r.action === action) counts.set(r.type, (counts.get(r.type) || 0) + 1)
    if (counts.size) {
      parts.push(`${action} ${[...counts].map(([type, n]) => amount(n, RECORD_WORDS[type] || ['record', 'records'])).join(', ')}`)
    }
  }
  const sentence = parts.join(' · ')

  return {
    headline: sentence.charAt(0).toUpperCase() + sentence.slice(1),
    detail: [...content].map(([tool, n]) => amount(n, CONTENT_WORDS[tool])).join(' · '),
    records: rows.map((r) => r.target).filter((t) => t.name).sort(byName),
    failures: all.filter((s) => !s.success),
    steps: all,
  }
}

// "Created equipment failed" reads as if it worked, so name the attempt instead.
export function attemptedStep(s: AgentStep): string {
  const words = s.tool.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function stepName(s: AgentStep): string {
  if (s.name) return s.name
  if (s.kind === 'read' && s.count != null) return `${s.count} found`
  return s.targets.map((t) => t.name).filter(Boolean).join(', ')
}
