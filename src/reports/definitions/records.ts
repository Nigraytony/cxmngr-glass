// Individual reports inside a custom report: the same report each record has
// on its own page, with the parts the user chose.
import http from '../../utils/http'
import { fetchFile } from '../../utils/storedFile'
import { useActionsStore } from '../../stores/actions'
import { useActionItemsStore } from '../../stores/actionItems'
import { fetchEntityRows, type EntityRowsResult } from '../data/fetchRows'
import type { SectionDef } from '../core/settings'
import { ACTIVITY_REPORT_SECTIONS, EQUIPMENT_REPORT_SECTIONS, ISSUE_REPORT_SECTIONS, TASK_REPORT_SECTIONS } from './sections'

export type RecordEntity = 'equipment' | 'activities' | 'tasks' | 'issues'
export const RECORD_ENTITIES: RecordEntity[] = ['equipment', 'activities', 'tasks', 'issues']

/** The parts a record's report can include here. */
export const RECORD_SECTIONS: Record<RecordEntity, SectionDef[]> = {
  equipment: EQUIPMENT_REPORT_SECTIONS.flatMap((s) => (s.key === 'fpt'
    ? [s, { key: 'blankFpt', label: 'Functional Tests with no results yet', enabled: false }]
    : [s])),
  activities: ACTIVITY_REPORT_SECTIONS.filter((s) => !s.label.includes('Word export')),
  tasks: TASK_REPORT_SECTIONS,
  issues: ISSUE_REPORT_SECTIONS,
}

/** Default title of a section of these reports. */
export const RECORD_TITLES: Record<RecordEntity, string> = {
  equipment: 'Equipment Reports', activities: 'Activity Reports', tasks: 'Task Reports', issues: 'Issue Reports',
}

export const HAS_PHOTO_LIMIT: Record<RecordEntity, boolean> = { equipment: true, activities: true, tasks: false, issues: false }

export function defaultRecordSections(entity: RecordEntity): Record<string, boolean> {
  return Object.fromEntries(RECORD_SECTIONS[entity].map((s) => [s.key, s.enabled !== false]))
}

export const recordId = (r: any): string => String(r?._id || r?.id || '')

export function recordLabel(entity: RecordEntity, r: any): string {
  const parts = entity === 'equipment' ? [r?.tag, r?.title]
    : entity === 'issues' ? [r?.number != null ? `#${r.number}` : '', r?.title]
      : entity === 'tasks' ? [r?.wbs, r?.name]
        : [r?.name]
  return parts.map((p) => String(p ?? '').trim()).filter(Boolean).join(' - ') || 'Untitled'
}

export interface RecordsContext {
  project: any
  projectId: string
  /** The project's rows for an entity, loaded once per report. */
  rows: (entity: any) => Promise<EntityRowsResult>
  /** Full equipment records, loaded once per report. */
  equipment: Map<string, Promise<any>>
}

export function recordsContext(project: any, projectId: string, rows?: RecordsContext['rows']): RecordsContext {
  return { project, projectId, rows: rows || ((entity) => fetchEntityRows(entity, projectId)), equipment: new Map() }
}

const byId = (rows: any[]): Record<string, any> => Object.fromEntries(rows.map((r) => [recordId(r), r]))
const gone = (e: any) => e?.response?.status === 404

async function rowsOf(ctx: RecordsContext, entity: string): Promise<EntityRowsResult> {
  const data = await ctx.rows(entity)
  if (data.failed) throw new Error(`${entity} could not be loaded`)
  return data
}

function fullEquipment(ctx: RecordsContext, id: string): Promise<any> {
  let hit = ctx.equipment.get(id)
  if (!hit) {
    hit = http.get(`/api/equipment/${id}`, { params: { includePhotos: true } }).then((r) => ({ ...r.data, id }))
    ctx.equipment.set(id, hit)
  }
  return hit
}

async function equipmentBytes(ctx: RecordsContext, eq: any, sections: Record<string, boolean>, photoLimit?: number): Promise<ArrayBuffer> {
  const { generateEquipmentPdf } = await import('../../utils/equipmentReport')
  const [issues, spaces] = await Promise.all([
    sections.issues === false ? { rows: [] } : rowsOf(ctx, 'issues'),
    sections.info === false || !eq.spaceId ? { rows: [] } : rowsOf(ctx, 'spaces').catch(() => ({ rows: [] })),
  ])
  return generateEquipmentPdf(eq, ctx.project, byId(issues.rows), byId(spaces.rows), {
    include: sections,
    photoLimit,
    includeBlankFpt: sections.blankFpt === true,
    pageNumbers: false,
  })
}

/** One record's report as a PDF without page numbers. Throws when its data can't be loaded. */
export async function generateRecordPdf(
  ctx: RecordsContext,
  entity: RecordEntity,
  row: any,
  chosen: Record<string, boolean> = {},
  photoLimit?: number,
): Promise<ArrayBuffer | Uint8Array> {
  const sections = { ...defaultRecordSections(entity), ...chosen }
  const id = recordId(row)
  const { project, projectId } = ctx

  if (entity === 'equipment') return equipmentBytes(ctx, await fullEquipment(ctx, id), sections, photoLimit)

  if (entity === 'issues') {
    const [{ assembleIssueModelFor }, { generateIssueDetailPdf }] = await Promise.all([import('./issue/report'), import('./issue/pdf')])
    return generateIssueDetailPdf(await assembleIssueModelFor({ ...row, id, projectId }, project), { project, sections, pageNumbers: false })
  }

  if (entity === 'tasks') {
    const { generateTaskPdf } = await import('./task')
    const { rows, ctx: lookup } = await rowsOf(ctx, 'tasks')
    const activity = row.activityId ? (await ctx.rows('activities')).rows.find((a) => recordId(a) === String(row.activityId)) : null
    const dependsOn = (row.dependencies || []).map((d: any) => {
      const t = rows.find((x) => [recordId(x), String(x.taskId || ''), String(x.wbs || '')].includes(String(d)))
      return t ? recordLabel('tasks', t) : ''
    }).filter(Boolean)
    return generateTaskPdf(row, { project, sections, ctx: lookup, activityName: activity?.name, dependsOn })
  }

  // Activity
  const [{ data: activity }, { activityReportScope }, { assembleActivityReportModel }, { generateActivityReportPdf }, { fetchAzureRecordPhotos }] = await Promise.all([
    http.get(`/api/activities/${id}`, { params: { includePhotos: true } }),
    import('./activity/gather'),
    import('./activity/model'),
    import('./activity/pdf'),
    import('./issue/report'),
  ])
  const equipment: any[] = []
  for (const eqId of [...new Set<string>((activity.systems || []).map((s: any) => String(s?._id || s || '').trim()).filter(Boolean))]) {
    try { equipment.push(await fullEquipment(ctx, eqId)) } catch (e) { if (!gone(e)) throw e }
  }
  const [issues, azurePhotos, actions, actionItems] = await Promise.all([
    rowsOf(ctx, 'issues'),
    fetchAzureRecordPhotos(projectId, 'Activity', id, 60),
    useActionsStore().list(id, projectId).catch(() => []),
    useActionItemsStore().list(id, projectId).catch(() => []),
  ])
  const scope = activityReportScope({ activity: { ...activity, id }, equipment, allIssues: issues.rows, azurePhotos })
  const model = assembleActivityReportModel({
    activity: { ...activity, id },
    project,
    equipment,
    issues: scope.scopedIssues,
    directIssueIds: scope.directIds,
    actions,
    actionItems,
    photos: scope.reportPhotos,
  })
  const equipmentAppendixBytes: ArrayBuffer[] = []
  if (sections.equipmentReports) {
    for (const eq of equipment) {
      const own = Object.fromEntries((eq.reportSettings?.sections || []).map((s: any) => [s.key, s.enabled !== false]))
      equipmentAppendixBytes.push(await equipmentBytes(ctx, eq, { ...defaultRecordSections('equipment'), ...own }, eq.reportSettings?.photoLimit ?? photoLimit))
    }
  }
  const attachmentsPdfBytes: ArrayBuffer[] = []
  if (sections.attachments) {
    for (const a of (activity.attachments || [])) {
      const file = String(a?.filename || a?.url || '').toLowerCase().split(/[?#]/)[0]
      if (!a?.url || !(String(a?.type || '').toLowerCase().includes('pdf') || file.endsWith('.pdf'))) continue
      try { const res = await fetchFile(String(a.url)); if (res.ok) attachmentsPdfBytes.push(await res.arrayBuffer()) } catch (e) { /* as on the activity page */ }
    }
  }
  return generateActivityReportPdf(model, {
    project,
    sections: { minutes: sections.description, issues: sections.issues, equipment: sections.equipmentList, photos: sections.photos },
    photoLogLimit: Math.min(photoLimit ?? 6, 8),
    includePhotoAppendix: sections.photos ? undefined : false,
    equipmentAppendixBytes,
    attachmentsPdfBytes,
    pageNumbers: false,
  })
}
