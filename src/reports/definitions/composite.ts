// The custom report composer's renderers (Phase 7, custom reports Stage 2):
// a saved composite definition is DATA — an ordered list of blocks — and
// these functions render it to a branded PDF on the kit, or export its table
// blocks as an XLSX workbook (one sheet per table).
import { ReportDoc } from '../core/frame'
import { drawTable } from '../core/table'
import { drawCoverPage } from '../core/cover'
import { drawToc, estimateTocPages, type TocEntry } from '../core/toc'
import { dateStamp, deliverPdf, deliverPdfBytes, openDeliveryWindow, reportFileName } from '../core/deliver'
import { normalizePdfText, splitText } from '../core/text'
import { SANS, setColor } from '../core/tokens'
import { drawCharts, firstRowHeight } from '../core/charts'
import { withReportTheme } from '../core/themes'
import { cellValue, columnsForKeys, defaultColumnKeys, ENTITY_COLUMNS, ENTITY_LABELS } from '../data/columns'
import { fetchEntityRows, type ComposerEntity, type EntityRowsResult } from '../data/fetchRows'
import { buildCharts, fetchEquipmentProgress, needsProgress, type AnalyticsEntity } from '../data/analytics'
import { generateRecordPdf, recordId, recordLabel, recordsContext, RECORD_TITLES, type RecordEntity } from './records'
import http from '../../utils/http'

export type ComposerBlock = {
  id: string
  type: 'cover' | 'heading' | 'text' | 'pageBreak' | 'summary' | 'table' | 'documents' | 'toc' | 'analytics' | 'records'
  // cover
  title?: string
  subtitle?: string
  byLine?: string
  imageDataUrl?: string
  // heading / text
  text?: string
  level?: 1 | 2
  // summary / table
  entity?: ComposerEntity
  groupBy?: string
  columns?: string[]
  sortBy?: string
  sortDir?: 'asc' | 'desc'
  limit?: number
  // documents
  folderId?: string
  folderPath?: string
  // analytics
  charts?: string[]
  /** Picked chart types by chart key; the chart's own default when missing. */
  chartTypes?: Record<string, string>
  // records: individual reports, with the parts to include
  recordIds?: string[]
  sections?: Record<string, boolean>
  photoLimit?: number
}

export interface CompositeDefinition {
  blocks: ComposerBlock[]
  orientation?: 'portrait' | 'landscape'
  /** A key from REPORT_THEMES; the standard look when omitted. */
  theme?: string
}

/** Fetch each referenced entity once, shared across blocks. */
async function prefetchEntities(definition: CompositeDefinition, projectId: string): Promise<Map<string, EntityRowsResult>> {
  const entities = [...new Set(
    (definition.blocks || [])
      .filter((b) => ['table', 'summary', 'analytics', 'records'].includes(b.type) && b.entity)
      .map((b) => String(b.entity)),
  )]
  const cache = new Map<string, EntityRowsResult>()
  await Promise.all(entities.map(async (e) => {
    try {
      cache.set(e, await fetchEntityRows(e as ComposerEntity, projectId))
    } catch (err) {
      cache.set(e, { rows: [], ctx: {}, failed: true })
    }
  }))
  return cache
}

/** A block's title, in the report's heading color. */
function blockTitle(rd: ReportDoc, title: string, size = 11.5) {
  const doc = rd.doc
  doc.setFont(SANS, 'bold'); doc.setFontSize(size)
  setColor(doc, 'heading')
  doc.text(normalizePdfText(title), rd.margin, rd.y)
  setColor(doc, 'text')
  doc.setFont(SANS, 'normal')
  rd.y += 6
}

/** One muted line, for "nothing here" notes. */
function note(rd: ReportDoc, text: string) {
  rd.doc.setFont(SANS, 'normal'); rd.doc.setFontSize(9)
  setColor(rd.doc, 'muted')
  rd.ensureSpace(6)
  rd.doc.text(text, rd.margin, rd.y)
  setColor(rd.doc, 'text')
  rd.y += 6
}

/** Say so when data could not be loaded, rather than print an empty table. */
function drawLoadFailure(rd: ReportDoc) {
  rd.doc.setFont(SANS, 'normal'); rd.doc.setFontSize(9)
  rd.doc.setTextColor(185, 28, 28)
  rd.ensureSpace(6)
  rd.doc.text('This data could not be loaded. Generate the report again.', rd.margin, rd.y)
  rd.doc.setTextColor(0)
  rd.y += 8
}

function resolveTableColumns(block: ComposerBlock) {
  const defs = ENTITY_COLUMNS[String(block.entity)] || []
  let keys = Array.isArray(block.columns) && block.columns.length ? block.columns : defaultColumnKeys(defs)
  // Reports saved when tasks had a description: its text is in the notes now.
  if (block.entity === 'tasks') keys = [...new Set(keys.map((k: string) => (k === 'description' ? 'notes' : k)))]
  return columnsForKeys(defs, keys)
}

function tableRowsFor(block: ComposerBlock, data: EntityRowsResult): any[] {
  let rows = [...(data?.rows || [])]
  const defs = ENTITY_COLUMNS[String(block.entity)] || []
  const sortCol = block.sortBy ? defs.find((d) => d.key === block.sortBy) : null
  if (sortCol) {
    const dir = block.sortDir === 'desc' ? -1 : 1
    rows.sort((a, b) => {
      const av = cellValue(sortCol, a, data.ctx)
      const bv = cellValue(sortCol, b, data.ctx)
      const an = Number(av); const bn = Number(bv)
      if (!Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== '') return (an - bn) * dir
      return av.localeCompare(bv) * dir
    })
  }
  const limit = Number(block.limit || 0)
  if (limit > 0) rows = rows.slice(0, limit)
  return rows
}

function summaryCounts(block: ComposerBlock, data: EntityRowsResult): Array<{ label: string; count: number }> {
  const defs = ENTITY_COLUMNS[String(block.entity)] || []
  const col = defs.find((d) => d.key === block.groupBy) || null
  const counts = new Map<string, number>()
  for (const row of data?.rows || []) {
    const label = (col ? cellValue(col, row, data.ctx) : '') || '—'
    counts.set(label, (counts.get(label) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
}

export interface GenerateCompositeOptions {
  project: any
  projectId: string
  name: string
  definition: CompositeDefinition
  /** Called before each individual report, which can take a few seconds. */
  onProgress?: (n: number, total: number) => void
}

/** A finished PDF placed into the report; `numbered` ones get the report's page numbers. */
type InsertedPdf = { bytes: ArrayBuffer | Uint8Array; pages: number; numbered?: boolean }

type FolderFile = { id: string; originalName: string; contentType: string; sizeBytes: number }

function fileIsPdf(f: FolderFile): boolean {
  return String(f.contentType || '').includes('pdf') || /\.pdf$/i.test(String(f.originalName || ''))
}

function formatBytes(n: number): string {
  const b = Number(n || 0)
  if (!b) return '—'
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`
  return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

/** The folder's files; null when they can't be loaded. */
async function fetchFolderFiles(projectId: string, folderId: string): Promise<FolderFile[] | null> {
  try {
    const { data } = await http.get(`/api/projects/${projectId}/docs/files`, { params: { folderId } })
    return (Array.isArray(data?.files) ? data.files : [])
      .filter((f: any) => f && f.status === 'ready')
      .map((f: any) => ({
        id: String(f.id || ''),
        originalName: String(f.originalName || 'Document'),
        contentType: String(f.contentType || ''),
        sizeBytes: Number(f.sizeBytes || 0),
      }))
  } catch (e) {
    return null
  }
}

/** Fetch a Documents-module file's bytes via its short-lived download URL. */
async function fetchFileBytes(projectId: string, fileId: string): Promise<ArrayBuffer | null> {
  try {
    const { data } = await http.get(`/api/projects/${projectId}/docs/files/${fileId}/download-url`)
    const url = String(data?.downloadUrl || '')
    if (!url) return null
    const res = await fetch(url)
    if (!res.ok) return null
    return await res.arrayBuffer()
  } catch (e) {
    return null
  }
}

type DocsBlockData = { files: FolderFile[] | null; pdfs: InsertedPdf[]; merged: Set<string> }

/**
 * Fetch every documents block's file list AND its PDF bytes up front, so
 * (a) the merge phase doesn't refetch and (b) the TOC can offset its page
 * numbers by the pages each merge will insert.
 */
async function prefetchDocumentsBlocks(definition: CompositeDefinition, projectId: string): Promise<Map<string, DocsBlockData>> {
  const docBlocks = (definition.blocks || []).filter((b) => b.type === 'documents' && b.folderId)
  const out = new Map<string, DocsBlockData>()
  if (!docBlocks.length) return out
  const { PDFDocument } = await import('pdf-lib')
  await Promise.all(docBlocks.map(async (b) => {
    const files = await fetchFolderFiles(projectId, String(b.folderId))
    const pdfs: InsertedPdf[] = []
    const merged = new Set<string>()
    for (const f of (files || []).filter(fileIsPdf)) {
      const bytes = await fetchFileBytes(projectId, f.id)
      if (!bytes) continue
      try {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
        pdfs.push({ bytes, pages: src.getPageCount() })
        merged.add(f.id)
      } catch (e) { /* skip unloadable file */ }
    }
    out.set(b.id, { files, pdfs, merged })
  }))
  return out
}

type RecordReport = { row: any; label: string; pdf: InsertedPdf | null }

/** Generate the individual reports of every records block, one at a time. */
async function prefetchRecordBlocks(
  opts: GenerateCompositeOptions,
  cache: Map<string, EntityRowsResult>,
): Promise<Map<string, RecordReport[]>> {
  const out = new Map<string, RecordReport[]>()
  const blocks = opts.definition.blocks.filter((b) => b.type === 'records' && b.entity && b.recordIds?.length)
  if (!blocks.length) return out
  const { PDFDocument } = await import('pdf-lib')
  const pending = new Map<string, Promise<EntityRowsResult>>()
  const ctx = recordsContext(opts.project, opts.projectId, (entity) => {
    const known = cache.get(entity)
    if (known) return Promise.resolve(known)
    if (!pending.has(entity)) pending.set(entity, fetchEntityRows(entity, opts.projectId).catch(() => ({ rows: [], ctx: {}, failed: true })))
    return pending.get(entity)!
  })
  const total = blocks.reduce((n, b) => n + b.recordIds!.length, 0)
  let done = 0
  for (const b of blocks) {
    const entity = b.entity as RecordEntity
    const rows = new Map((cache.get(entity)?.rows || []).map((r) => [recordId(r), r]))
    const reports: RecordReport[] = []
    for (const id of b.recordIds!) {
      opts.onProgress?.(++done, total)
      const row = rows.get(id)
      if (!row) continue // deleted since it was picked
      let pdf: InsertedPdf | null = null
      try {
        const bytes = await generateRecordPdf(ctx, entity, row, b.sections, b.photoLimit)
        pdf = { bytes, pages: (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount(), numbered: true }
      } catch (e) {
        console.error('[custom report] individual report failed', entity, id, e)
      }
      reports.push({ row, label: recordLabel(entity, row), pdf })
    }
    out.set(b.id, reports)
  }
  return out
}

/** Put finished PDFs into the report after the given pages, and number them. */
async function insertPdfs(base: ArrayBuffer, inserts: Array<{ afterPage: number; pdfs: InsertedPdf[] }>, marginMm: number): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const doc = await PDFDocument.load(base, { ignoreEncryption: true })
  const numbered = new Set<any>()
  // Last position first, so earlier positions stay as recorded.
  for (const ins of [...inserts].sort((a, b) => b.afterPage - a.afterPage)) {
    let at = ins.afterPage
    for (const pdf of ins.pdfs) {
      const src = await PDFDocument.load(pdf.bytes, { ignoreEncryption: true })
      for (const p of await doc.copyPages(src, src.getPageIndices())) {
        doc.insertPage(at++, p)
        if (pdf.numbered) numbered.add(p.node)
      }
    }
  }
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const mm = 72 / 25.4
  doc.getPages().forEach((page, i) => {
    if (!numbered.has(page.node)) return
    const text = `Page ${i + 1}`
    page.drawText(text, { x: page.getWidth() - marginMm * mm - font.widthOfTextAtSize(text, 8), y: 12 * mm, size: 8, font, color: rgb(100 / 255, 116 / 255, 139 / 255) })
  })
  return doc.save()
}

const entityLabel = (b: ComposerBlock) => ENTITY_LABELS[String(b.entity)] || String(b.entity || '')
const analyticsTitle = (b: ComposerBlock) => b.title || `${entityLabel(b)} Analytics`
const recordsTitle = (b: ComposerBlock) => b.title || RECORD_TITLES[b.entity as RecordEntity]

function tocEntryTitle(b: ComposerBlock): string | null {
  if (b.type === 'heading') return String(b.text || 'Heading')
  if (b.type === 'table') return b.title || ENTITY_LABELS[String(b.entity)] || 'Table'
  if (b.type === 'summary') return b.title || `Summary — ${ENTITY_LABELS[String(b.entity)] || b.entity || ''}`
  if (b.type === 'documents') return b.title || 'Documents'
  if (b.type === 'analytics') return analyticsTitle(b)
  if (b.type === 'records') return recordsTitle(b)
  return null
}

export async function generateCompositePdf(opts: GenerateCompositeOptions): Promise<void> {
  if (!opts.definition?.blocks?.length) return
  // The delivery tab must open inside the click, before any await.
  const dlWin = openDeliveryWindow()
  try {
    await withReportTheme(opts.definition.theme, () => renderComposite(opts, dlWin))
  } catch (e) {
    try { dlWin?.close() } catch (err) { /* already closed */ }
    throw e
  }
}

async function renderComposite(opts: GenerateCompositeOptions, dlWin: Window | null): Promise<void> {
  const blocks = Array.isArray(opts.definition?.blocks) ? opts.definition.blocks : []
  const cache = await prefetchEntities(opts.definition, opts.projectId)
  const progress = blocks.some((b) => b.type === 'analytics' && needsProgress(String(b.entity), b.charts))
    ? await fetchEquipmentProgress(opts.projectId)
    : null
  const recordReports = await prefetchRecordBlocks(opts, cache)
  const rd = await ReportDoc.create({
    title: opts.name || 'Custom Report',
    footerLabel: opts.name || 'Custom Report',
    project: opts.project,
    orientation: opts.definition?.orientation === 'landscape' ? 'landscape' : 'portrait',
  })
  const doc = rd.doc
  const docsCache = await prefetchDocumentsBlocks(opts.definition, opts.projectId)
  // Finished PDFs (documents, individual reports) go in after rendering, right
  // after the page their block ended on; whatever follows starts a new page.
  const inserts: Array<{ afterPage: number; pdfs: InsertedPdf[] }> = []
  const insertAfterBlock = (pdfs: InsertedPdf[]) => {
    if (!pdfs.length) return
    inserts.push({ afterPage: rd.pageNo, pdfs })
    insertOffset += pdfs.reduce((n, p) => n + p.pages, 0)
    startNewPage = true
  }
  let startNewPage = false
  let insertOffset = 0
  // TOC bookkeeping: entries carry FINAL-document page numbers, so every
  // entry is offset by the pages that earlier documents blocks will insert.
  const tocEntries: TocEntry[] = []
  let tocStartPage = 0
  const tocTitles = blocks
    .flatMap((b) => [
      { title: tocEntryTitle(b), indent: b.type === 'heading' && b.level === 2 ? 1 : 0 },
      ...(recordReports.get(b.id) || []).map((r) => ({ title: r.label, indent: 1 })),
    ])
    .filter((t): t is { title: string; indent: number } => !!t.title)
  const pushTocEntry = (b: ComposerBlock) => {
    const title = tocEntryTitle(b)
    if (!title) return
    tocEntries.push({
      title,
      pageNo: rd.pageNo + insertOffset,
      // Link to the page as numbered in the jsPDF doc (pre-merge); the
      // annotation follows the page object when merged PDFs shift it later.
      linkPageNo: rd.pageNo,
      indent: b.type === 'heading' && b.level === 2 ? 1 : 0,
    })
  }

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (startNewPage) {
      startNewPage = false
      // These two start their own page.
      if (b.type !== 'pageBreak' && b.type !== 'cover') rd.newPage()
    }
    if (b.type === 'cover') {
      // First-block cover paints over page 1 (its own background); a cover
      // later in the flow gets its own fresh page.
      if (i > 0) rd.newPage()
      await drawCoverPage(doc, { margin: rd.margin, pageWidth: rd.pageWidth, pageHeight: rd.pageHeight }, {
        title: b.title || opts.name || 'Custom Report',
        subtitle: b.subtitle || String(opts.project?.name || ''),
        byLine: b.byLine || '',
        imageDataUrl: b.imageDataUrl || '',
      })
      if (i < blocks.length - 1) rd.newPage()
      continue
    }
    if (b.type === 'pageBreak') {
      rd.newPage()
      continue
    }
    if (b.type === 'toc') {
      // The TOC gets its own reserved page(s); entries are backfilled after
      // the whole report has rendered (so page numbers are known).
      if (rd.y > rd.headerBottomY + 1) rd.newPage()
      tocStartPage = rd.pageNo
      const est = estimateTocPages(doc, tocTitles, {
        margin: rd.margin,
        pageWidth: rd.pageWidth,
        pageHeight: rd.pageHeight,
        startY: rd.headerBottomY + 2,
        bottomLimit: rd.bottomLimit,
      })
      for (let k = 1; k < est; k++) rd.newPage()
      if (i < blocks.length - 1) rd.newPage()
      continue
    }
    if (b.type === 'heading') {
      const size = b.level === 2 ? 11.5 : 13
      doc.setFont(SANS, 'bold'); doc.setFontSize(size)
      const lines = splitText(doc, normalizePdfText(String(b.text || '')), rd.contentWidth)
      rd.ensureSpace(lines.length * (size * 0.5) + 6)
      pushTocEntry(b)
      setColor(doc, 'heading')
      doc.text(lines, rd.margin, rd.y)
      setColor(doc, 'text')
      rd.y += lines.length * (size * 0.5) + 3
      doc.setFont(SANS, 'normal')
      continue
    }
    if (b.type === 'text') {
      doc.setFont(SANS, 'normal'); doc.setFontSize(9.5)
      const paragraphs = String(b.text || '').split(/\n+/).map((p) => normalizePdfText(p)).filter(Boolean)
      for (const p of paragraphs) {
        const lines = splitText(doc, p, rd.contentWidth)
        for (const line of lines) {
          rd.ensureSpace(6)
          doc.text(line, rd.margin, rd.y)
          rd.y += 5
        }
        rd.y += 2
      }
      continue
    }
    if (b.type === 'summary' && b.entity) {
      const data = cache.get(String(b.entity)) || { rows: [], ctx: {} }
      const defs = ENTITY_COLUMNS[String(b.entity)] || []
      const groupLabel = defs.find((d) => d.key === b.groupBy)?.label || b.groupBy || ''
      rd.ensureSpace(24)
      pushTocEntry(b)
      blockTitle(rd, b.title || `${ENTITY_LABELS[String(b.entity)] || b.entity} by ${groupLabel}`)
      if (data.failed) { drawLoadFailure(rd); continue }
      doc.setFont(SANS, 'normal'); doc.setFontSize(9.5)
      rd.ensureSpace(6)
      doc.setTextColor(100)
      doc.text(`Total: ${data.rows.length}`, rd.margin, rd.y)
      doc.setTextColor(0)
      rd.y += 6
      const counts = summaryCounts(b, data)
      if (counts.length) {
        drawTable(rd, {
          columns: [
            { key: 'label', label: groupLabel || 'Value', weight: 3 },
            { key: 'count', label: 'Count', weight: 0.7 },
          ],
          rows: counts,
          cellText: (row: any, key) => String(row[key] ?? ''),
        })
      }
      rd.y += 2
      continue
    }
    if (b.type === 'documents') {
      const cached = docsCache.get(b.id) || { files: [], pdfs: [], merged: new Set<string>() }
      const files = cached.files
      rd.ensureSpace(24)
      pushTocEntry(b)
      blockTitle(rd, b.title || 'Documents')
      if (b.folderPath) {
        doc.setFont(SANS, 'normal'); doc.setFontSize(8.5)
        doc.setTextColor(100)
        rd.ensureSpace(5)
        doc.text(`Folder: ${normalizePdfText(b.folderPath)}`, rd.margin, rd.y)
        doc.setTextColor(0)
        rd.y += 5
      }
      if (!files) {
        drawLoadFailure(rd)
      } else if (!files.length) {
        note(rd, b.folderId ? 'No documents in the selected folder.' : 'No folder selected.')
      } else {
        drawTable(rd, {
          columns: [
            { key: 'originalName', label: 'Document', weight: 2.6 },
            { key: 'contentType', label: 'Type', weight: 1.2 },
            { key: 'sizeBytes', label: 'Size', weight: 0.6 },
            { key: 'inReport', label: 'In report', weight: 0.7 },
          ],
          rows: files,
          cellText: (row: any, key) => {
            if (key === 'sizeBytes') return formatBytes(row.sizeBytes)
            if (key === 'inReport') return cached.merged.has(row.id) ? 'included' : fileIsPdf(row) ? 'could not be added' : 'listed only'
            return String(row[key] ?? '')
          },
        })
        insertAfterBlock(cached.pdfs)
      }
      rd.y += 2
      continue
    }
    if (b.type === 'analytics' && b.entity) {
      const data = cache.get(String(b.entity)) || { rows: [], ctx: {} }
      const charts = data.failed ? [] : buildCharts(b.entity as AnalyticsEntity, b.charts || [], data, progress, b.chartTypes)
      rd.ensureSpace(14 + firstRowHeight(rd, charts))
      pushTocEntry(b)
      blockTitle(rd, analyticsTitle(b))
      if (data.failed) { drawLoadFailure(rd); continue }
      if (charts.length) drawCharts(rd, charts)
      else note(rd, 'No charts selected.')
      continue
    }
    if (b.type === 'records' && b.entity) {
      const reports = recordReports.get(b.id) || []
      rd.ensureSpace(24)
      pushTocEntry(b)
      blockTitle(rd, recordsTitle(b))
      if (cache.get(String(b.entity))?.failed) { drawLoadFailure(rd); continue }
      if (!reports.length) { note(rd, 'Nothing selected.'); continue }
      // An index of what follows. Its page numbers depend on where it ends,
      // so they are written once it is drawn.
      const pageCells: Array<{ row: number; x: number; y: number; h: number; pageNumber: number }> = []
      drawTable(rd, {
        columns: [
          { key: 'label', label: entityLabel(b), weight: 4 },
          { key: 'status', label: 'Status', weight: 1.2 },
          { key: 'page', label: 'Page', weight: 1 },
        ],
        rows: reports,
        cellText: (r: any, key) => (key === 'label' ? normalizePdfText(r.label) : key === 'status' ? String(r.row.status || '') : r.pdf ? '' : 'Not loaded'),
        onCellDrawn: (key, row, pos) => { if (key === 'page') pageCells.push({ row, ...pos }) },
      })
      const indexPage = rd.pageNo
      let page = indexPage + insertOffset + 1
      doc.setFont(SANS, 'normal'); doc.setFontSize(9); setColor(doc, 'text')
      reports.forEach((r, k) => {
        if (!r.pdf) return
        const cell = pageCells.find((c) => c.row === k)
        if (cell) {
          doc.setPage(cell.pageNumber)
          doc.text(String(page), cell.x + 2, cell.y + 4.4)
        }
        tocEntries.push({ title: r.label, pageNo: page, linkPageNo: indexPage, indent: 1 })
        page += r.pdf.pages
      })
      doc.setPage(indexPage)
      insertAfterBlock(reports.flatMap((r) => (r.pdf ? [r.pdf] : [])))
      continue
    }
    if (b.type === 'table' && b.entity) {
      const data = cache.get(String(b.entity)) || { rows: [], ctx: {} }
      const cols = resolveTableColumns(b)
      const rows = tableRowsFor(b, data)
      rd.ensureSpace(24)
      pushTocEntry(b)
      blockTitle(rd, b.title || ENTITY_LABELS[String(b.entity)] || String(b.entity))
      if (data.failed) { drawLoadFailure(rd); continue }
      if (!rows.length) {
        note(rd, 'No rows.')
      } else {
        const byKey = new Map(cols.map((c) => [c.key, c]))
        drawTable(rd, {
          columns: cols.map((c) => ({ key: c.key, label: c.label, weight: c.weight })),
          rows,
          cellText: (row, key) => {
            const col = byKey.get(key)
            return col ? cellValue(col, row, data.ctx) : ''
          },
        })
      }
      rd.y += 2
      continue
    }
  }

  // Backfill the TOC onto its reserved page(s), now that every entry's
  // final page number (render page + merge-insert offsets) is known.
  if (tocStartPage > 0 && tocEntries.length) {
    drawToc(doc, tocEntries, {
      margin: rd.margin,
      pageWidth: rd.pageWidth,
      pageHeight: rd.pageHeight,
      startPage: tocStartPage,
      startY: rd.headerBottomY + 2,
      bottomLimit: rd.bottomLimit,
      // Reserved pages already carry the branded header from rd.newPage().
      drawPageHeader: () => {},
    })
    try { doc.setPage(doc.getNumberOfPages()) } catch (e) { /* ignore */ }
  }

  const fname = reportFileName([String(opts.project?.name || ''), opts.name || 'custom-report'])
  // Print the page numbers of the finished report, as the contents page does.
  rd.pageNumberOf = (p) => p + inserts.filter((ins) => ins.afterPage < p).reduce((n, ins) => n + ins.pdfs.reduce((a, x) => a + x.pages, 0), 0)
  if (!inserts.length) deliverPdf(rd.finish(), fname, dlWin)
  else deliverPdfBytes(await insertPdfs(rd.output(), inserts, rd.margin), fname, dlWin)
}

/** Export every table block as a sheet in one XLSX workbook. */
export async function generateCompositeXlsx(opts: GenerateCompositeOptions): Promise<number> {
  const blocks = (opts.definition?.blocks || []).filter((b) => b.type === 'table' && b.entity)
  if (!blocks.length) return 0
  const cache = await prefetchEntities(opts.definition, opts.projectId)
  const failed = blocks.find((b) => cache.get(String(b.entity))?.failed)
  if (failed) throw new Error(`${ENTITY_LABELS[String(failed.entity)] || failed.entity} could not be loaded. Please try again.`)
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  const usedNames = new Set<string>()
  for (const b of blocks) {
    const data = cache.get(String(b.entity)) || { rows: [], ctx: {} }
    const cols = resolveTableColumns(b)
    const rows = tableRowsFor(b, data)
    const sheetRows = rows.map((row) => {
      const out: Record<string, string> = {}
      for (const c of cols) out[c.label] = cellValue(c, row, data.ctx)
      return out
    })
    const ws = XLSX.utils.json_to_sheet(sheetRows, { header: cols.map((c) => c.label) })
    ws['!cols'] = cols.map((c) => ({ wch: Math.max(10, Math.min(40, c.label.length + 6)) }))
    let name = String(b.title || ENTITY_LABELS[String(b.entity)] || b.entity).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || 'Sheet'
    let unique = name
    let n = 2
    while (usedNames.has(unique)) unique = `${name} ${n++}`.slice(0, 31)
    usedNames.add(unique)
    XLSX.utils.book_append_sheet(wb, ws, unique)
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = reportFileName([String(opts.project?.name || ''), opts.name || 'custom-report'], 'xlsx')
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return blocks.length
}

export function newBlockId(): string {
  return `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** `dateStamp` re-exported so the composer page can label drafts. */
export { dateStamp }
