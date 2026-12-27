// Activity report view-model (Stage 1 of the Activity report redesign —
// docs/activity_report_redesign.md). One assembly pass builds everything the
// renderers need; the jsPDF renderer (pdf.ts) and the future docx renderer
// both consume this model so the two outputs can't drift. Sections whose data
// is missing are omitted by the renderers, never printed empty.

import { dateOnlyToLocal, formatDateOnly } from '../../core/dates'

export type SeverityBucket = 'High' | 'Medium' | 'Low'

export interface SessionBullet {
  text: string
  /** Bold lead ("Decision:", "Benchmark:") split off when present. */
  lead?: string
  /** Trailing cross-reference ("→ Issues #2, #3"), rendered in accent. */
  ref?: string
  /** Trailing status word rendered green (e.g. "Closed"). */
  closed?: boolean
}

/** A styled run of inline text (bold/italic honored from the rich editor;
 *  accent = trailing "→ …" cross-reference, green = trailing "Closed"). */
export interface RichRun {
  text: string
  bold?: boolean
  italic?: boolean
  accent?: boolean
  green?: boolean
}

/** A block of session content parsed from the description HTML. */
export type ContentBlock =
  | { kind: 'paragraph'; runs: RichRun[] }
  | { kind: 'bullet'; depth: number; marker: string; runs: RichRun[] }
  | { kind: 'subheading'; text: string }

export interface SessionVM {
  name: string
  /** Muted meta lines under the name (time, location/participants). */
  meta: string[]
  /** Structured-session bullets (Stage 2 sessions[] editor). */
  bullets: SessionBullet[]
  /** Rich blocks parsed from descriptionHtml — wins over bullets when set. */
  blocks?: ContentBlock[]
}

export interface IssueVM {
  number: string
  tag: string
  title: string
  description: string
  recommendation: string
  severity: SeverityBucket
  status: string
  metaLine: string
  /** First linked photo (data URL) for the thumbnail column. */
  photoSrc?: string
  /** Set when this issue collapses onto an earlier identical one. */
  sameAs?: string
}

export interface EquipmentRowVM {
  tag: string
  name: string
  makeModel: string
  pfcDone: number
  pfcTotal: number
  fptDone: number
  fptTotal: number
  openIssues: number
  worstSeverity: SeverityBucket | null
}

export interface PhotoVM {
  dataUrl: string
  caption: string
  /** Equipment tag chips (mono, gray). */
  tags: string[]
  /** Linked issue chips ("#15"), rendered in the severity red. */
  issueRefs: string[]
}

export interface ActionItemVM {
  id: string // "A-1"
  action: string
  owner: string
  due: string
  ref: string // issue numbers or a free note ("Obs."), "—" when none
  done: boolean
}

export interface AttendeeVM {
  name: string
  org: string
  present: boolean
}

export interface ActivityReportModel {
  reportId: string
  eyebrow: string
  title: string
  subtitle: string
  issuedDate: string
  footerLabel: string
  runningTitle: string
  metaStrip: Array<{ label: string; value: string; mono?: boolean }>
  kpis: Array<{ value: string; label: string; warn?: boolean }>
  summaryItems: string[]
  nextVisit: string
  sessions: SessionVM[]
  actionItems: ActionItemVM[]
  issues: IssueVM[]
  issueCounts: { high: number; medium: number; low: number; fromWalk: number; fromChecklists: number }
  observations: string[]
  equipmentRows: EquipmentRowVM[]
  remainingByTrade: Array<{ trade: string; count: number; items: string[] }>
  photos: PhotoVM[]
  heroPhoto: PhotoVM | null
  attendees: AttendeeVM[]
  revisionRows: Array<{ rev: string; date: string; description: string; by: string }>
  preparedBy: string
  reviewedBy: string
}

export interface ActivityReportInput {
  activity: any
  project: any
  /** Full equipment records linked to the activity. */
  equipment: any[]
  /** Issues already resolved per the scope rule (directly linked + open on scoped equipment). */
  issues: any[]
  /** Which of those issue ids are DIRECTLY linked to the activity ("site walk" source). */
  directIssueIds: Set<string>
  /** Action sub-records (for the "reviews completed" KPI). */
  actions: any[]
  /** ActionItem records (A-1 … work owed; Stage 2). */
  actionItems?: any[]
  /** Activity photos, already as data URLs (Azure + legacy base64), with meta. */
  photos: Array<{ dataUrl: string; caption?: string; tags?: string[]; issueRefs?: string[]; isCover?: boolean }>
}

// ---------------------------------------------------------------------------

const TYPE_PREFIX: Record<string, string> = {
  'Site Visit Review': 'SV',
  'Cx Meeting': 'CX',
  'Functional Test': 'FT',
  'Seasonal Test': 'ST',
  'Design Review': 'DR',
  'Submittal Review': 'SUB',
  'Warranty Review': 'WR',
  'Training Review': 'TR',
  'Installation Review': 'IR',
  'Startup Review': 'SU',
  'Test and Balance Review': 'TAB',
}

function deriveReportId(activity: any): string {
  const type = String(activity?.type || '')
  const prefix = TYPE_PREFIX[type]
    || type.split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 3).toUpperCase()
    || 'RPT'
  const m = String(activity?.name || '').match(/(\d+)\s*$/)
  return m ? `${prefix}-${m[1].padStart(2, '0')}` : prefix
}

function fmtLongDate(d: any): string {
  const dt = dateOnlyToLocal(d)
  if (!dt || isNaN(dt.getTime())) return ''
  return dt.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
}

function fmtShortDate(d: any): string {
  const dt = dateOnlyToLocal(d)
  if (!dt || isNaN(dt.getTime())) return ''
  return dt.toLocaleDateString('en-US')
}

export function severityBucket(sev: any): SeverityBucket | 'Observation' {
  const s = String(sev || '').toLowerCase()
  if (s === 'critical' || s === 'high') return 'High'
  if (s === 'medium') return 'Medium'
  if (s === 'comment') return 'Observation'
  return 'Low'
}

const isClosed = (st: any) => ['closed', 'cancelled'].includes(String(st || '').toLowerCase())

/** Issue fields are sometimes rich text; the report prints plain text only. */
function plainText(v: any): string {
  const s = String(v ?? '')
  if (!/[<&]/.test(s)) return s.trim()
  try {
    const d = new DOMParser().parseFromString(s, 'text/html')
    return String(d.body.textContent || '').replace(/\s+/g, ' ').trim()
  } catch (e) {
    return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  }
}

// ---- description HTML -> sessions (fallback until structured sessions[] ship)

function textOf(el: Element): string {
  return String(el.textContent || '').replace(/\s+/g, ' ').trim()
}

function toBullet(text: string): SessionBullet | null {
  let t = text.trim()
  if (!t) return null
  const b: SessionBullet = { text: t }
  const lead = t.match(/^([A-Z][A-Za-z ]{2,18}):\s+/)
  if (lead) {
    b.lead = lead[1] + ':'
    t = t.slice(lead[0].length)
  }
  const refIdx = t.lastIndexOf('→')
  if (refIdx > 0) {
    b.ref = '→ ' + t.slice(refIdx + 1).trim()
    t = t.slice(0, refIdx).trim()
  }
  if (/\bClosed\.?$/.test(t)) {
    b.closed = true
    t = t.replace(/\s*Closed\.?$/, '').trim()
  }
  b.text = t
  return b
}

// ---- rich-run extraction (honors b/strong + i/em through the HTML walk)

function collectRuns(node: Node, ctx: { bold: boolean; italic: boolean }, out: RichRun[], skip?: (el: Element) => boolean): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = String(node.textContent || '').replace(/\s+/g, ' ')
    if (t) out.push({ text: t, bold: ctx.bold || undefined, italic: ctx.italic || undefined })
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return
  const el = node as Element
  if (skip && skip(el)) return
  const tag = el.tagName.toLowerCase()
  if (tag === 'br') {
    out.push({ text: ' ' })
    return
  }
  const next = {
    bold: ctx.bold || tag === 'b' || tag === 'strong',
    italic: ctx.italic || tag === 'i' || tag === 'em',
  }
  for (const child of Array.from(el.childNodes)) collectRuns(child, next, out, skip)
}

/** Concatenated plain text of a run list. */
const runsText = (runs: RichRun[]) => runs.map(r => r.text).join('')

/** Split a run list at a character offset of its concatenated text. */
function splitRunsAt(runs: RichRun[], idx: number): [RichRun[], RichRun[]] {
  const head: RichRun[] = []
  const tail: RichRun[] = []
  let pos = 0
  for (const r of runs) {
    const end = pos + r.text.length
    if (end <= idx) head.push(r)
    else if (pos >= idx) tail.push(r)
    else {
      head.push({ ...r, text: r.text.slice(0, idx - pos) })
      tail.push({ ...r, text: r.text.slice(idx - pos) })
    }
    pos = end
  }
  return [head, tail]
}

/** Trim/collapse whitespace and mark trailing "→ …" (accent) / "Closed" (green). */
function finishRuns(raw: RichRun[]): RichRun[] {
  let runs = raw.filter(r => r.text)
  // trim leading/trailing whitespace across the block
  while (runs.length && !runs[0].text.trim()) runs.shift()
  while (runs.length && !runs[runs.length - 1].text.trim()) runs.pop()
  if (runs.length) {
    runs[0] = { ...runs[0], text: runs[0].text.replace(/^\s+/, '') }
    const last = runs.length - 1
    runs[last] = { ...runs[last], text: runs[last].text.replace(/\s+$/, '') }
  }
  const full = runsText(runs)
  if (!full.trim()) return []
  const refIdx = full.lastIndexOf('→')
  if (refIdx > 0) {
    const [head, tail] = splitRunsAt(runs, refIdx)
    runs = [...head, ...tail.map(r => ({ ...r, accent: true }))]
  } else {
    const m = full.match(/\bClosed\.?\s*$/)
    if (m && typeof m.index === 'number') {
      const [head, tail] = splitRunsAt(runs, m.index)
      runs = [...head, ...tail.map(r => ({ ...r, green: true }))]
    }
  }
  return runs
}

const isList = (el: Element) => ['ul', 'ol'].includes(el.tagName.toLowerCase())

function parseBlocksInto(el: Element, blocks: ContentBlock[], depth = 0): void {
  const tag = el.tagName.toLowerCase()
  if (tag === 'p' || tag === 'blockquote') {
    const raw: RichRun[] = []
    collectRuns(el, { bold: false, italic: false }, raw)
    const runs = finishRuns(raw)
    if (runs.length) blocks.push({ kind: 'paragraph', runs })
  } else if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const t = textOf(el)
    if (t) blocks.push({ kind: 'subheading', text: t })
  } else if (tag === 'ul' || tag === 'ol') {
    let n = 1
    for (const li of Array.from(el.querySelectorAll(':scope > li'))) {
      const raw: RichRun[] = []
      collectRuns(li, { bold: false, italic: false }, raw, isList)
      const runs = finishRuns(raw)
      if (runs.length) blocks.push({ kind: 'bullet', depth, marker: tag === 'ol' ? `${n}.` : '•', runs })
      n++
      for (const nested of Array.from(li.querySelectorAll(':scope > ul, :scope > ol'))) {
        parseBlocksInto(nested, blocks, depth + 1)
      }
    }
  } else if (tag === 'div' || tag === 'section' || tag === 'article') {
    for (const child of Array.from(el.children)) parseBlocksInto(child, blocks, depth)
  } else {
    // Unknown block (table, pre, …): fall back to its plain text.
    const t = textOf(el)
    if (t) blocks.push({ kind: 'paragraph', runs: finishRuns([{ text: t }]) })
  }
}

export function parseSessionsFromHtml(html: string): SessionVM[] {
  const out: SessionVM[] = []
  if (!html || typeof document === 'undefined') return out
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
  } catch (e) {
    return out
  }
  let current: SessionVM | null = null
  const ensure = (): SessionVM => {
    if (!current) {
      current = { name: 'Notes', meta: [], bullets: [], blocks: [] }
      out.push(current)
    }
    return current
  }
  for (const el of Array.from(doc.body.children)) {
    const tag = el.tagName.toLowerCase()
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      current = { name: textOf(el), meta: [], bullets: [], blocks: [] }
      out.push(current)
    } else {
      parseBlocksInto(el, ensure().blocks as ContentBlock[])
    }
  }
  return out.filter(s => (s.blocks && s.blocks.length) || s.meta.length)
}

// ---- equipment helpers

function getAttr(eq: any, keys: string[]): string {
  const rows: any[] = Array.isArray(eq?.attributes) ? eq.attributes : []
  for (const k of keys) {
    const hit = rows.find((r: any) => String(r?.key || '').toLowerCase().replace(/[\s:]+$/, '').includes(k))
    if (hit && hit.value) return String(hit.value)
  }
  if (eq?.attributes && !Array.isArray(eq.attributes) && typeof eq.attributes === 'object') {
    for (const [k, v] of Object.entries(eq.attributes)) {
      if (keys.some(kk => k.toLowerCase().includes(kk)) && v) return String(v)
    }
  }
  return ''
}

function checklistItemDone(it: any): boolean {
  if (typeof it?.done !== 'undefined') return !!it.done
  const ans = String(it?.answer ?? '').toLowerCase()
  return ans === 'yes' || ans === 'na'
}

export function pfcCounts(eq: any): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const s of (Array.isArray(eq?.checklists) ? eq.checklists : [])) {
    const items: any[] = Array.isArray(s?.questions) ? s.questions : (Array.isArray(s?.items) ? s.items : [])
    for (const it of items) {
      total++
      if (checklistItemDone(it)) done++
    }
  }
  return { done, total }
}

function fptRecorded(t: any): boolean {
  if (t?.pass === true || t?.pass === false) return true
  const rows: any[] = Array.isArray(t?.rows) ? t.rows : []
  return rows.some((r: any) => String(r?.actual ?? '').trim() !== '' || r?.pass === true || r?.pass === false || String(r?.pass ?? '').trim() !== '')
}

// ---------------------------------------------------------------------------

export function assembleActivityReportModel(input: ActivityReportInput): ActivityReportModel {
  const { activity, project, equipment, actions } = input
  const reportId = String(activity?.reportId || '').trim() || deriveReportId(activity)
  const issued = fmtShortDate(new Date())
  const typeLabel = String(activity?.type || 'Activity').replace(/\s*Review$/, '')

  // Revision history (Stage 2); the latest row is the issued revision.
  const revs = (Array.isArray(activity?.revisions) ? activity.revisions : [])
    .filter((r: any) => r && (r.description || r.date || typeof r.rev === 'number'))
  const currentRev = revs.length ? revs[revs.length - 1] : null
  const revLabel = `Rev ${currentRev ? Number(currentRev.rev ?? 0) : 0} · Issued ${(currentRev && currentRev.date) || issued}`

  // ---- issues (already scoped by the caller; normalize, sort, collapse)
  const observations: string[] = []
  const rawIssues = (input.issues || []).filter((i: any) => !isClosed(i?.status))
  const normalized: Array<IssueVM & { _sortSev: number; _num: number }> = []
  for (const i of rawIssues) {
    const bucket = severityBucket(i?.severity)
    const id = String(i?.id || i?._id || '')
    const direct = input.directIssueIds.has(id)
    if (bucket === 'Observation') {
      const txt = [plainText(i?.title), plainText(i?.description)].filter(Boolean).join(' — ')
      if (txt) observations.push(txt)
      continue
    }
    const originRaw = String(i?.origin || '').trim()
    const source = originRaw
      ? originRaw[0].toUpperCase() + originRaw.slice(1)
      : (direct ? 'Site walk' : 'Checklist')
    const metaBits = [
      source,
      i?.dateFound ? `Raised ${fmtShortDate(i.dateFound) || String(i.dateFound)}` : '',
      i?.assignedTo ? `Resp. ${i.assignedTo}` : '',
      i?.dueDate ? `Due ${formatDateOnly(i.dueDate)}` : '',
    ].filter(Boolean)
    normalized.push({
      number: String(i?.number ?? ''),
      tag: String(i?.tag || ''),
      title: plainText(i?.title),
      description: plainText(i?.description),
      recommendation: plainText(i?.recommendation),
      severity: bucket,
      status: String(i?.status || 'Open'),
      metaLine: metaBits.join(' · '),
      photoSrc: (Array.isArray(i?.photos) && i.photos[0] && (i.photos[0].data || i.photos[0].url)) || undefined,
      _sortSev: bucket === 'High' ? 0 : bucket === 'Medium' ? 1 : 2,
      _num: Number(i?.number) || 0,
    })
  }
  normalized.sort((a, b) => a._sortSev - b._sortSev || a._num - b._num)
  // Collapse identical descriptions ("Same condition as #15").
  const seenDesc = new Map<string, string>()
  for (const v of normalized) {
    const key = v.description.toLowerCase().replace(/\s+/g, ' ').trim()
    if (key.length > 20) {
      const first = seenDesc.get(key)
      if (first) {
        v.sameAs = first
        v.description = `Same condition as #${first}.`
        v.recommendation = ''
      } else {
        seenDesc.set(key, v.number)
      }
    }
  }
  const issues: IssueVM[] = normalized.map(({ _sortSev, _num, ...v }) => v)
  const fromChecklists = issues.filter(i => i.metaLine.toLowerCase().startsWith('checklist')).length
  const issueCounts = {
    high: issues.filter(i => i.severity === 'High').length,
    medium: issues.filter(i => i.severity === 'Medium').length,
    low: issues.filter(i => i.severity === 'Low').length,
    fromWalk: issues.filter(i => i.metaLine.toLowerCase().startsWith('site walk')).length,
    fromChecklists,
  }

  // ---- action items (Stage 2 collection) --------------------------------
  const issueNoById = new Map<string, string>(
    (input.issues || []).map((i: any) => [String(i?.id || i?._id || ''), String(i?.number ?? '')]),
  )
  const actionItems: ActionItemVM[] = (input.actionItems || [])
    .slice()
    .sort((a: any, b: any) => (Number(a?.sequence) || 0) - (Number(b?.sequence) || 0))
    .map((ai: any, idx: number) => {
      const refs = (Array.isArray(ai?.issueIds) ? ai.issueIds : [])
        .map((iid: any) => issueNoById.get(String((iid as any)?.id || (iid as any)?._id || iid)) || '')
        .filter(Boolean)
        .map((n: string) => `#${n}`)
      return {
        id: `A-${Number(ai?.sequence) || idx + 1}`,
        action: plainText(ai?.description),
        owner: String(ai?.owner || ''),
        due: String(ai?.due || ''),
        ref: refs.join(' ') || String(ai?.refNote || '') || '—',
        done: String(ai?.status || '') === 'Complete',
      }
    })

  // ---- equipment matrix + remaining-by-trade rollup
  const sevRank: Record<SeverityBucket, number> = { High: 0, Medium: 1, Low: 2 }
  const equipmentRows: EquipmentRowVM[] = equipment.map((eq: any) => {
    const pfc = pfcCounts(eq)
    const tests: any[] = Array.isArray(eq?.functionalTests) ? eq.functionalTests : []
    const tag = String(eq?.tag || '')
    const eqIssues = issues.filter(i => i.tag && i.tag.toLowerCase() === tag.toLowerCase())
    let worst: SeverityBucket | null = null
    for (const i of eqIssues) if (!worst || sevRank[i.severity] < sevRank[worst]) worst = i.severity
    const make = getAttr(eq, ['make', 'manufacturer', 'mfr'])
    const model = getAttr(eq, ['model'])
    return {
      tag,
      name: String(eq?.title || eq?.name || ''),
      makeModel: [make, model].filter(Boolean).join(' '),
      pfcDone: pfc.done,
      pfcTotal: pfc.total,
      fptDone: tests.filter(fptRecorded).length,
      fptTotal: tests.length,
      openIssues: eqIssues.length,
      worstSeverity: worst,
    }
  })
  const tradeMap = new Map<string, string[]>()
  for (const eq of equipment) {
    const tag = String(eq?.tag || '')
    for (const s of (Array.isArray(eq?.checklists) ? eq.checklists : [])) {
      const items: any[] = Array.isArray(s?.questions) ? s.questions : (Array.isArray(s?.items) ? s.items : [])
      const open = items.filter((it: any) => !checklistItemDone(it))
      if (!open.length) continue
      const trade = String(s?.title || 'General')
      const list = tradeMap.get(trade) || []
      for (const it of open) {
        const q = String(it?.question_text ?? it?.text ?? '').trim()
        if (q) list.push(`${tag}: ${q.length > 70 ? q.slice(0, 67) + '…' : q}`)
      }
      tradeMap.set(trade, list)
    }
  }
  const remainingByTrade = Array.from(tradeMap.entries())
    .map(([trade, items]) => ({ trade, count: items.length, items }))
    .sort((a, b) => b.count - a.count)

  // ---- photos
  const allPhotos: PhotoVM[] = (input.photos || [])
    .filter(p => p && p.dataUrl)
    .map(p => ({
      dataUrl: p.dataUrl,
      caption: plainText(p.caption || ''),
      tags: (Array.isArray(p.tags) ? p.tags : []).map(t => String(t)).filter(Boolean),
      issueRefs: (Array.isArray(p.issueRefs) ? p.issueRefs : []).map(r => String(r)).filter(Boolean),
    }))
  const heroPhoto = allPhotos.length ? allPhotos[0] : null

  // ---- summary of findings (Stage 2 rich-text field; never auto-generated)
  const summaryItems: string[] = []
  const summaryHtml = String(activity?.summary || '').trim()
  if (summaryHtml && typeof document !== 'undefined') {
    try {
      const d = new DOMParser().parseFromString(summaryHtml, 'text/html')
      const lis = Array.from(d.querySelectorAll('li'))
      const nodes = lis.length ? lis : Array.from(d.body.querySelectorAll('p'))
      for (const el of nodes) {
        const t = textOf(el)
        if (t) summaryItems.push(t)
      }
      if (!summaryItems.length) {
        const t = String(d.body.textContent || '').replace(/\s+/g, ' ').trim()
        if (t) summaryItems.push(t)
      }
    } catch (e) { /* ignore */ }
  }

  // ---- sessions: structured list (Stage 2) wins; legacy H3 parse fallback
  const structuredSessions: SessionVM[] = (Array.isArray(activity?.sessions) ? activity.sessions : [])
    .map((s: any) => ({
      name: String(s?.name || ''),
      meta: [String(s?.time || ''), String(s?.location || '')].map(v => v.trim()).filter(Boolean),
      bullets: (Array.isArray(s?.bullets) ? s.bullets : [])
        .map((b: any) => toBullet(plainText(b)))
        .filter(Boolean) as SessionBullet[],
    }))
    .filter((s: SessionVM) => s.name || s.bullets.length)

  // ---- attendance
  const attendees: AttendeeVM[] = (Array.isArray(activity?.attendees) ? activity.attendees : [])
    .filter((a: any) => String(a?.name || '').trim())
    .map((a: any) => ({
      name: String(a.name).trim(),
      org: [String(a?.company || '').trim(), String(a?.role || '').trim()].filter(Boolean).join(' · '),
      present: a?.signedIn !== false,
    }))
    .sort((a: AttendeeVM, b: AttendeeVM) => Number(b.present) - Number(a.present))

  // ---- header/meta
  const reviewer = activity?.reviewer
  const preparedBy = reviewer ? [reviewer.firstName, reviewer.lastName].filter(Boolean).join(' ') : ''
  const ca = project?.commissioning_agent
  const caName = ca ? [ca.firstName, ca.lastName].filter(Boolean).join(' ') : ''
  const start = fmtLongDate(activity?.startDate)
  const subtitleBits = [String(activity?.name || ''), start, String(activity?.location || '')].filter(Boolean)
  const phase = String(activity?.phase || '')
  const cxPhase = [phase ? phase[0].toUpperCase() + phase.slice(1) : '', String(activity?.milestone || '')].filter(Boolean).join(' · ')

  const openCount = issues.length
  const actionsTotal = (actions || []).length
  const actionsDone = (actions || []).filter((a: any) => String(a?.status || '') === 'Complete').length
  const kpis: ActivityReportModel['kpis'] = []
  if (equipment.length) kpis.push({ value: String(equipment.length), label: 'Equipment reviewed' })
  kpis.push({
    value: String(openCount),
    label: issueCounts.high ? `Open issues · ${issueCounts.high} high` : 'Open issues',
    warn: openCount > 0,
  })
  if (actionsTotal) kpis.push({ value: `${actionsDone} / ${actionsTotal}`, label: 'Reviews completed' })
  if (actionItems.length) kpis.push({ value: String(actionItems.length), label: 'Action items assigned' })

  const projectNo = String(project?.number || project?.projectNumber || project?.metadata?.number || '')

  return {
    reportId,
    eyebrow: `COMMISSIONING ${typeLabel.toUpperCase()} REPORT · ${reportId}`,
    title: String(project?.name || 'Project'),
    subtitle: subtitleBits.join(' · '),
    issuedDate: issued,
    footerLabel: `${reportId} · ${revLabel}`,
    runningTitle: [String(project?.name || ''), reportId, fmtShortDate(activity?.startDate)].filter(Boolean).join(' · '),
    metaStrip: [
      { label: 'Project No.', value: projectNo || '—', mono: true },
      { label: 'Prepared by', value: preparedBy || caName || '—' },
      { label: 'Cx phase', value: cxPhase || String(activity?.type || '—') },
      { label: 'Revision', value: revLabel },
    ],
    kpis,
    summaryItems,
    nextVisit: String(activity?.nextVisitDate || '').trim(),
    sessions: structuredSessions.length ? structuredSessions : parseSessionsFromHtml(String(activity?.descriptionHtml || '')),
    actionItems,
    issues,
    issueCounts,
    observations,
    equipmentRows,
    remainingByTrade,
    photos: allPhotos,
    heroPhoto,
    attendees,
    revisionRows: revs.length
      ? revs.map((r: any) => ({ rev: String(r.rev ?? 0), date: String(r.date || ''), description: String(r.description || ''), by: String(r.by || '') }))
      : [{ rev: '0', date: issued, description: 'Issued for distribution', by: preparedBy || caName || '' }],
    preparedBy: [preparedBy || caName, ca?.company].filter(Boolean).join(', '),
    reviewedBy: '',
  }
}
