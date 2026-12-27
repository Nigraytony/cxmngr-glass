// Per-entity column definitions for list exports (CSV/XLSX/List-PDF) and the
// column chooser. One definition per entity, shared by every output format.
import { formatDateOnly } from '../core/dates'
import { htmlToText } from '../core/text'
import { money } from './tasks'

export interface ColumnDef {
  key: string
  label: string
  /** Resolve the cell value; defaults to row[key]. ctx carries lookup maps. */
  accessor?: (row: any, ctx?: Record<string, any>) => any
  /** Relative width for the List PDF (core/table.ts); defaults to 1. */
  weight?: number
  /** Included by default in exports (true when omitted). */
  enabled?: boolean
}

function dateCell(v: any): string {
  if (!v) return ''
  try { return new Date(v).toLocaleDateString() } catch (e) { return String(v) }
}

// Lists send counts instead of the heavy arrays; full records have the arrays.
// Blank when there is neither, so a report never states a 0 nobody counted.
function countCell(count: any, list: any): string {
  if (Array.isArray(list)) return String(list.length)
  return typeof count === 'number' ? String(count) : ''
}

const isClosed = (issue: any) => ['closed', 'cancelled', 'canceled'].includes(String(issue?.status || '').toLowerCase())

export const ISSUE_COLUMNS: ColumnDef[] = [
  { key: 'number', label: '#', weight: 0.5 },
  { key: 'title', label: 'Title', weight: 1.5 },
  { key: 'description', label: 'Description', weight: 3, accessor: r => htmlToText(r?.description) },
  { key: 'type', label: 'Type' },
  { key: 'priority', label: 'Priority', weight: 0.625, accessor: r => r?.priority || r?.severity || '' },
  { key: 'status', label: 'Status', weight: 0.5 },
  { key: 'foundBy', label: 'Found By', enabled: false },
  { key: 'dateFound', label: 'Date Found', enabled: false, accessor: r => formatDateOnly(r?.dateFound) },
  { key: 'assignedTo', label: 'Assigned To', accessor: r => r?.assignedTo || r?.responsible_person || '' },
  { key: 'dueDate', label: 'Due Date', accessor: r => formatDateOnly(r?.dueDate) },
  { key: 'closedDate', label: 'Closed Date', enabled: false, accessor: r => formatDateOnly(r?.closedDate) },
  { key: 'location', label: 'Location' },
  { key: 'system', label: 'System' },
  { key: 'recommendation', label: 'Recommendation', weight: 2, enabled: false, accessor: r => htmlToText(r?.recommendation) },
  { key: 'resolution', label: 'Resolution', weight: 2, enabled: false, accessor: r => htmlToText(r?.resolution) },
  { key: 'createdAt', label: 'Created', enabled: false, accessor: r => dateCell(r?.createdAt) },
]

/** The first filled-in attribute with one of these names. */
function equipAttr(row: any, ...names: string[]): string {
  const src = row?.attributes
  const pairs: Array<[string, any]> = Array.isArray(src)
    ? src.filter((a: any) => a && typeof a === 'object').map((a: any) => [String(a.key || ''), a.value])
    : Object.entries(src || {})
  for (const name of names) {
    const hit = pairs.find(([key, value]) => value && key.trim().toLowerCase() === name.toLowerCase())
    if (hit) return String(hit[1])
  }
  return ''
}

export const EQUIPMENT_COLUMNS: ColumnDef[] = [
  { key: 'tag', label: 'Tag', weight: 0.8 },
  { key: 'title', label: 'Title', weight: 1.6 },
  { key: 'type', label: 'Type' },
  { key: 'system', label: 'System' },
  { key: 'status', label: 'Status' },
  { key: 'space', label: 'Space', accessor: (r, ctx) => {
    const chain = String(r?.spaceChain || '').trim()
    if (chain) return chain
    const sid = r?.spaceId ? String((r.spaceId as any)?._id || r.spaceId) : ''
    const sp = sid && ctx?.spacesById ? ctx.spacesById[sid] : null
    return sp ? String(sp.title || sp.tag || '') : String(r?.location || '')
  } },
  { key: 'responsible', label: 'Responsible', enabled: false },
  { key: 'manufacturer', label: 'Manufacturer', enabled: false, accessor: r => equipAttr(r, 'Manufacturer', 'Make') },
  { key: 'model', label: 'Model', enabled: false, accessor: r => equipAttr(r, 'Model') },
  { key: 'serial', label: 'Serial', enabled: false, accessor: r => equipAttr(r, 'Serial Number', 'Serial') },
  { key: 'description', label: 'Description', weight: 2, enabled: false, accessor: r => htmlToText(r?.description) },
  { key: 'checklists', label: 'Checklists', enabled: false, accessor: r => countCell(r?.checklistsCount, r?.checklists) },
  { key: 'functionalTests', label: 'FPTs', enabled: false, accessor: r => countCell(r?.fptCount, r?.functionalTests) },
  { key: 'issues', label: 'Open Issues', enabled: false, accessor: (r, ctx) => {
    if (typeof r?.openIssuesCount === 'number') return String(r.openIssuesCount)
    if (!Array.isArray(ctx?.issues)) return ''
    const eqId = String(r?.id || r?._id || '')
    return String(ctx.issues.filter((i: any) => String(i?.assetId || '') === eqId && !isClosed(i)).length)
  } },
  { key: 'updatedAt', label: 'Updated', enabled: false, accessor: r => dateCell(r?.updatedAt) },
]

export const ACTIVITY_COLUMNS: ColumnDef[] = [
  { key: 'name', label: 'Name', weight: 1.6 },
  { key: 'type', label: 'Type' },
  { key: 'startDate', label: 'Start', weight: 0.7, accessor: r => formatDateOnly(r?.startDate) },
  { key: 'endDate', label: 'End', weight: 0.7, accessor: r => formatDateOnly(r?.endDate) },
  { key: 'location', label: 'Location' },
  { key: 'description', label: 'Description', weight: 2.4, enabled: false, accessor: r => htmlToText(r?.descriptionHtml || r?.description) },
  { key: 'equipmentCount', label: 'Equipment', weight: 0.6, enabled: false, accessor: r => countCell(r?.equipmentCount, r?.equipment) },
  { key: 'issuesCount', label: 'Issues', weight: 0.6, enabled: false, accessor: r => countCell(r?.issuesCount, r?.issues) },
  { key: 'updatedAt', label: 'Updated', weight: 0.7, enabled: false, accessor: r => dateCell(r?.updatedAt) },
]

export const taskAssignee = (r: any, ctx?: Record<string, any>): string => {
  const id = String(r?.assignee?._id || r?.assignee || '')
  return id ? String(ctx?.peopleById?.[id] || '') : ''
}

export const TASK_COLUMNS: ColumnDef[] = [
  { key: 'wbs', label: 'WBS', weight: 0.6 },
  { key: 'name', label: 'Task', weight: 2.2 },
  { key: 'status', label: 'Status', weight: 0.9 },
  { key: 'percentComplete', label: 'Complete', weight: 0.8, accessor: r => (r?.percentComplete == null ? '' : `${r.percentComplete}%`) },
  { key: 'start', label: 'Start', weight: 0.8, accessor: r => formatDateOnly(r?.start) },
  { key: 'end', label: 'Finish', weight: 0.8, accessor: r => formatDateOnly(r?.end) },
  { key: 'duration', label: 'Duration', weight: 0.7, enabled: false },
  { key: 'assignee', label: 'Assignee', accessor: taskAssignee },
  { key: 'totalCost', label: 'Cost', weight: 0.8, enabled: false, accessor: r => money(r?.totalCost) },
  { key: 'description', label: 'Description', weight: 2, enabled: false, accessor: r => htmlToText(r?.description) },
  { key: 'notes', label: 'Notes', weight: 2, enabled: false, accessor: r => htmlToText(r?.notes) },
  { key: 'tags', label: 'Tags', enabled: false },
]

export const SPACE_COLUMNS: ColumnDef[] = [
  { key: 'tag', label: 'Tag', weight: 0.8 },
  { key: 'title', label: 'Title', weight: 1.6 },
  { key: 'type', label: 'Type' },
  { key: 'parentChain', label: 'Parent', weight: 1.6, accessor: (r, ctx) => {
    const chain = String(r?.parentChain || '').trim()
    if (chain) return chain
    const byId = ctx?.spacesById || {}
    const parts: string[] = []
    let cur: any = r?.parentSpace ? byId[String(r.parentSpace)] : null
    let depth = 0
    while (cur && depth < 10) {
      parts.unshift(String(cur.title || cur.tag || ''))
      cur = cur.parentSpace ? byId[String(cur.parentSpace)] : null
      depth++
    }
    return parts.filter(Boolean).join(' > ')
  } },
  { key: 'equipmentCount', label: 'Equipment', weight: 0.6, enabled: false, accessor: r => (r?.equipmentCount == null ? '' : String(r.equipmentCount)) },
  { key: 'subspacesCount', label: 'Sub-spaces', weight: 0.6, enabled: false, accessor: r => (r?.subspacesCount == null ? '' : String(r.subspacesCount)) },
  { key: 'issuesCount', label: 'Issues', weight: 0.6, enabled: false, accessor: r => (r?.issuesCount == null ? '' : String(r.issuesCount)) },
  { key: 'description', label: 'Description', weight: 2, enabled: false, accessor: r => htmlToText(r?.description) },
]

export const SYSTEM_COLUMNS: ColumnDef[] = [
  { key: 'tag', label: 'Tag', weight: 0.8 },
  { key: 'name', label: 'Name', weight: 1.6 },
  { key: 'type', label: 'Type' },
  { key: 'description', label: 'Description', weight: 2.4, accessor: r => htmlToText(r?.description) },
  { key: 'equipment', label: 'Equipment', weight: 0.6, enabled: false, accessor: r => String(Array.isArray(r?.equipmentIds) ? r.equipmentIds.length : 0) },
  { key: 'issues', label: 'Issues', weight: 0.6, enabled: false, accessor: r => String(Array.isArray(r?.issueIds) ? r.issueIds.length : 0) },
  { key: 'tags', label: 'Tags', enabled: false },
  { key: 'updatedAt', label: 'Updated', weight: 0.7, enabled: false, accessor: r => dateCell(r?.updatedAt) },
]

export const TEMPLATE_COLUMNS: ColumnDef[] = [
  { key: 'tag', label: 'Tag', weight: 0.8 },
  { key: 'title', label: 'Title', weight: 1.6 },
  { key: 'type', label: 'Type' },
  { key: 'system', label: 'System' },
  { key: 'status', label: 'Status' },
  { key: 'instancesCount', label: 'Instances', weight: 0.6, accessor: r => (r?.instancesCount == null ? '' : String(r.instancesCount)) },
  { key: 'checklists', label: 'Checklists', weight: 0.6, enabled: false, accessor: r => countCell(r?.checklistsCount, r?.checklists) },
  { key: 'functionalTests', label: 'FPTs', weight: 0.6, enabled: false, accessor: r => countCell(r?.functionalTestsCount, r?.functionalTests) },
  { key: 'description', label: 'Description', weight: 2, enabled: false, accessor: r => htmlToText(r?.description) },
  { key: 'tags', label: 'Tags', enabled: false },
  { key: 'updatedAt', label: 'Updated', weight: 0.7, enabled: false, accessor: r => dateCell(r?.updatedAt) },
]

export const OPR_ITEM_COLUMNS: ColumnDef[] = [
  { key: 'rank', label: 'Rank', weight: 0.5 },
  { key: 'text', label: 'OPR Item', weight: 3.2 },
  { key: 'category', label: 'Category', accessor: (r, ctx) => {
    const byId = ctx?.categoriesById || {}
    const c = r?.categoryId ? byId[String(r.categoryId)] : null
    return c ? String(c.name || '') : ''
  } },
  { key: 'score', label: 'Score', weight: 0.5, enabled: false },
  { key: 'status', label: 'Status', weight: 0.6 },
  { key: 'createdAt', label: 'Created', weight: 0.7, enabled: false, accessor: r => dateCell(r?.createdAt) },
]

/** Entity key → column definitions (for the composer and other cross-module consumers). */
export const ENTITY_COLUMNS: Record<string, ColumnDef[]> = {
  issues: ISSUE_COLUMNS,
  equipment: EQUIPMENT_COLUMNS,
  activities: ACTIVITY_COLUMNS,
  tasks: TASK_COLUMNS,
  spaces: SPACE_COLUMNS,
  systems: SYSTEM_COLUMNS,
  oprItems: OPR_ITEM_COLUMNS,
  templates: TEMPLATE_COLUMNS,
}

export const ENTITY_LABELS: Record<string, string> = {
  issues: 'Issues',
  equipment: 'Equipment',
  activities: 'Activities',
  tasks: 'Tasks',
  spaces: 'Spaces',
  systems: 'Systems',
  oprItems: 'OPR Items',
  templates: 'Templates',
}

/** Resolve a cell to display text (shared by CSV/XLSX/PDF). */
export function cellValue(col: ColumnDef, row: any, ctx?: Record<string, any>): string {
  try {
    const v = col.accessor ? col.accessor(row, ctx) : (row ? row[col.key] : '')
    if (v === null || v === undefined) return ''
    if (Array.isArray(v)) return v.map(x => String(x ?? '')).filter(Boolean).join(', ')
    if (typeof v === 'object') return String((v as any).name ?? (v as any).title ?? '')
    return String(v)
  } catch (e) {
    return ''
  }
}

/** The default-enabled subset, used when the user has no saved selection. */
export function defaultColumnKeys(defs: ColumnDef[]): string[] {
  return defs.filter(d => d.enabled !== false).map(d => d.key)
}

/** Order the defs by a saved key selection (unknown keys dropped). */
export function columnsForKeys(defs: ColumnDef[], keys: string[]): ColumnDef[] {
  const byKey = new Map(defs.map(d => [d.key, d]))
  return keys.map(k => byKey.get(k)).filter(Boolean) as ColumnDef[]
}
