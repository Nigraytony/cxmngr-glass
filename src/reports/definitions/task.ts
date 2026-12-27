// One task's report. Values are the rolled-up ones the Tasks page shows.
import { ReportDoc } from '../core/frame'
import { drawBrandHeading, drawFactsGrid } from '../core/blocks'
import { formatDateOnly } from '../core/dates'
import { drawTable } from '../core/table'
import { htmlToText, normalizePdfText, splitText } from '../core/text'
import { SANS } from '../core/tokens'
import { cellValue, columnsForKeys, TASK_COLUMNS, taskAssignee } from '../data/columns'
import { money, TASK_EXPENSES } from '../data/tasks'

export async function generateTaskPdf(
  task: any,
  opts: { project?: any; sections?: Record<string, boolean>; ctx?: Record<string, any>; activityName?: string; dependsOn?: string[] } = {},
): Promise<ArrayBuffer> {
  const on = (k: string) => opts.sections?.[k] !== false
  const name = [task.wbs, task.name].filter(Boolean).join(' ')
  const rd = await ReportDoc.create({
    title: `Task ${name}`,
    footerLabel: 'Task Report',
    project: opts.project,
    titleFontSize: 13,
    pageNumbers: false,
    footerDate: false,
  })
  const doc = rd.doc as any
  const paragraph = (title: string, html: any) => {
    const lines = splitText(doc, normalizePdfText(htmlToText(html)), rd.contentWidth)
    if (!lines.join('').trim()) return
    drawBrandHeading(rd, title, undefined, 13)
    for (const l of lines) {
      rd.ensureSpace(5)
      doc.text(l, rd.margin, rd.y)
      rd.y += 5
    }
    rd.y += 2
  }

  if (on('details')) {
    drawBrandHeading(rd, 'Details', undefined, 13)
    drawFactsGrid(rd, [
      { label: 'WBS', value: String(task.wbs || '') },
      { label: 'Status', value: String(task.status || '') },
      { label: 'Percent complete', value: `${task.percentComplete || 0}%` },
      { label: 'Start', value: formatDateOnly(task.start) },
      { label: 'Finish', value: formatDateOnly(task.end) },
      { label: 'Duration', value: task.duration == null ? '' : String(task.duration) },
      { label: 'Assignee', value: taskAssignee(task, opts.ctx) },
      { label: 'Activity', value: opts.activityName || '' },
      { label: 'Depends on', value: (opts.dependsOn || []).join(', ') },
      { label: 'Tags', value: (Array.isArray(task.tags) ? task.tags : []).join(', ') },
    ])
  }
  if (on('description')) paragraph('Description', task.description)
  if (on('notes')) paragraph('Notes', task.notes)
  if (on('subtasks') && task.subtasks?.length) {
    drawBrandHeading(rd, 'Subtasks', undefined, 13)
    const cols = columnsForKeys(TASK_COLUMNS, ['wbs', 'name', 'status', 'percentComplete', 'start', 'end', 'assignee'])
    drawTable(rd, { columns: cols, rows: task.subtasks, cellText: (r, key) => cellValue(cols.find((c) => c.key === key)!, r, opts.ctx) })
  }
  if (on('costs')) {
    // A parent's cost is its subtasks'; its own expenses are not part of it.
    const expenses = task.subtasks?.length ? [] : TASK_EXPENSES.filter((e) => Number(task.expenses?.[e.key]))
    drawBrandHeading(rd, 'Costs', undefined, 13)
    drawFactsGrid(rd, [
      { label: 'Total cost', value: money(task.totalCost) || 'Not set' },
      ...expenses.map((e) => ({ label: e.label, value: money(task.expenses[e.key]) })),
    ])
  }
  doc.setFont(SANS, 'normal')
  return rd.output()
}
