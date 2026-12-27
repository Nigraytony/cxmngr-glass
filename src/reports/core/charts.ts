// Charts drawn as real shapes and text (sharp in print, selectable), two
// across. Every bar, column, point and slice carries its number, so nothing
// depends on color alone.
import type { ReportDoc } from './frame'
import type { Chart, ChartPart } from '../data/analytics'
import { normalizePdfText, splitText } from './text'
import { COLORS, SANS } from './tokens'
import { sliceColors } from './themes'

const GAP = 8
const BAR_H = 4
const LINE_H = 3.6

const ink = (doc: any, c: number[]) => doc.setTextColor(c[0], c[1], c[2])
const fill = (doc: any, c: number[]) => doc.setFillColor(c[0], c[1], c[2])

const OTHER = [148, 163, 184]
const partColor = (tone: ChartPart['tone']): number[] => (typeof tone === 'number'
  ? sliceColors()[tone]
  : { good: COLORS.pass, bad: COLORS.fail, main: COLORS.chart, rest: COLORS.hairline, other: OTHER }[tone])

const RING = 32
const PLOT_H = 28
const textOf = (n: number) => n.toLocaleString('en-US')

/** The text on one line, shortened to fit. */
function fit(doc: any, text: string, w: number): string {
  const t = normalizePdfText(text)
  if (doc.getTextWidth(t) <= w) return t
  let n = t.length
  while (n > 1 && doc.getTextWidth(`${t.slice(0, n)}…`) > w) n--
  return `${t.slice(0, n).trimEnd()}…`
}

function drawRing(doc: any, parts: ChartPart[], total: number, cx: number, cy: number) {
  const R = RING / 2
  const r = R * 0.62
  const at = (radius: number, turn: number): [number, number] =>
    [cx + radius * Math.sin(turn * 2 * Math.PI), cy - radius * Math.cos(turn * 2 * Math.PI)]
  doc.setDrawColor(255, 255, 255); doc.setLineWidth(0.4)
  let from = 0
  for (const p of parts) {
    const to = from + p.value / total
    const steps = Math.max(2, Math.ceil((to - from) * 120))
    const arc = (radius: number) => Array.from({ length: steps + 1 }, (_, i) => at(radius, from + ((to - from) * i) / steps))
    const pts = [...arc(R), ...arc(r).reverse()]
    fill(doc, partColor(p.tone))
    // A white outline separates the slices; a full ring has nothing to separate.
    doc.lines(pts.slice(1).map((q, i) => [q[0] - pts[i][0], q[1] - pts[i][1]]), pts[0][0], pts[0][1], [1, 1], parts.length > 1 ? 'FD' : 'F', true)
    from = to
  }
  doc.setFont(SANS, 'bold'); doc.setFontSize(12); ink(doc, COLORS.heading)
  doc.text(textOf(total), cx, cy + 1.5, { align: 'center' })
}

function drawLegend(doc: any, parts: ChartPart[], total: number, x: number, top: number, w: number) {
  parts.forEach((p, i) => {
    const y = top + i * 4.8
    fill(doc, partColor(p.tone)); doc.rect(x, y - 2.3, 2.6, 2.6, 'F')
    doc.setFont(SANS, 'normal'); doc.setFontSize(8); ink(doc, COLORS.text)
    const share = (p.value / total) * 100
    const value = `${textOf(p.value)} (${share > 0 && share < 1 ? '<1' : Math.round(share)}%)`
    doc.text(value, x + w, y, { align: 'right' })
    doc.text(fit(doc, p.label, w - 6.5 - doc.getTextWidth(value)), x + 4.5, y)
  })
}

/** Columns or a line over labels, which turn when they don't fit. Returns the height. */
function plot(doc: any, chart: Extract<Chart, { type: 'bar' | 'column' | 'line' }>, x: number, top: number, w: number, measure: boolean): number {
  doc.setFont(SANS, 'normal'); doc.setFontSize(8)
  const n = chart.bars.length
  let slot = Math.min(w / n, 30)
  const room = slot - 1.5
  // Wrap labels under their column; turn them only when a word is too wide.
  const wrapped = chart.bars.map((b) => splitText(doc, normalizePdfText(b.label), room))
  const turned = chart.bars.some((b, i) => wrapped[i].length > 3
    || normalizePdfText(b.label).split(/\s+/).some((word) => doc.getTextWidth(word) > room))
  const labels = turned ? chart.bars.map((b) => fit(doc, b.label, 26)) : []
  const widths = labels.map((l) => doc.getTextWidth(l) * Math.SQRT1_2)
  // Turned labels reach left of their column, so leave the first ones room.
  const pad = turned ? Math.max(0, ...widths.map((lw, i) => lw + 1 - (i + 0.5) * slot)) : 0
  slot = Math.min((w - pad) / n, 30)
  const labelH = turned ? Math.max(...widths) + 4 : 1.5 + Math.max(...wrapped.map((l) => l.length)) * LINE_H
  if (measure) return PLOT_H + labelH + 4

  const base = top + 4 + PLOT_H
  const max = Math.max(1, ...chart.bars.map((b) => b.value))
  const cx = (i: number) => x + pad + (i + 0.5) * slot
  const topOf = (v: number) => base - (PLOT_H * v) / max
  doc.setDrawColor(COLORS.hairline[0], COLORS.hairline[1], COLORS.hairline[2]); doc.setLineWidth(0.2)
  doc.line(x + pad, base, x + pad + slot * n, base)
  if (chart.type === 'line') {
    doc.setDrawColor(COLORS.chart[0], COLORS.chart[1], COLORS.chart[2]); doc.setLineWidth(0.6)
    for (let i = 1; i < n; i++) doc.line(cx(i - 1), topOf(chart.bars[i - 1].value), cx(i), topOf(chart.bars[i].value))
  }
  chart.bars.forEach((b, i) => {
    fill(doc, COLORS.chart)
    const y = topOf(b.value)
    if (chart.type === 'line') {
      doc.setDrawColor(255, 255, 255); doc.setLineWidth(0.4)
      doc.circle(cx(i), y, 1.1, 'FD')
    } else if (b.value > 0) {
      const cw = Math.min(slot * 0.6, 9)
      const h = base - y
      const r = Math.min(0.9, h / 2, cw / 2)
      // Square at the axis, rounded at the value end.
      doc.roundedRect(cx(i) - cw / 2, y, cw, 2 * r, r, r, 'F')
      doc.rect(cx(i) - cw / 2, y + r, cw, h - r, 'F')
    }
    ink(doc, COLORS.text)
    // A zero on the line sits on the axis, where the line would cross its label.
    if (b.value || chart.type !== 'line') doc.text(textOf(b.value), cx(i), y - (chart.type === 'line' ? 2.2 : 1.2), { align: 'center' })
    if (turned) doc.text(labels[i], cx(i) + 1 - widths[i], base + 3 + widths[i], { angle: 45 })
    else wrapped[i].forEach((l, k) => doc.text(l, cx(i), base + 4 + k * LINE_H, { align: 'center' }))
  })
  return PLOT_H + labelH + 4
}

type Row = { lines: string[]; h: number }

function barRows(doc: any, chart: Extract<Chart, { type: 'bar' | 'column' | 'line' }>, labelW: number): Row[] {
  doc.setFont(SANS, 'normal'); doc.setFontSize(8)
  return chart.bars.map((b) => {
    const all = splitText(doc, normalizePdfText(b.label), labelW - 2)
    const lines = all.slice(0, 2)
    if (all.length > 2) lines[1] = `${lines[1].slice(0, -2)}…`
    return { lines, h: Math.max(BAR_H + 2.2, lines.length * LINE_H + 1.8) }
  })
}

/** Draws one chart (or, with `measure`, only returns its height). */
function chartAt(doc: any, chart: Chart, x: number, top: number, w: number, measure = false): number {
  const labelW = w * 0.4
  const valueW = 11
  let y = top + 4
  if (!measure) {
    doc.setFont(SANS, 'bold'); doc.setFontSize(9.5); ink(doc, COLORS.heading)
    doc.text(normalizePdfText(chart.title), x, y)
  }
  y += 3
  const line = (text: string) => {
    if (!measure) {
      doc.setFont(SANS, 'normal'); doc.setFontSize(8); ink(doc, COLORS.muted)
      doc.text(normalizePdfText(text), x, y + 2)
    }
    y += 5
  }

  if (chart.type === 'failed') {
    line('This data could not be loaded.')
  } else if ('parts' in chart) {
    const shown = chart.parts.filter((p) => p.value > 0)
    const total = shown.reduce((a, p) => a + p.value, 0)
    if (!total) line('Nothing to show yet.')
    else if (chart.headline) line(chart.headline)
    else y += 1
    const legendH = shown.length * 4.8
    if (total && chart.type === 'donut') {
      const h = Math.max(RING, legendH)
      if (!measure) {
        drawRing(doc, shown, total, x + RING / 2, y + h / 2)
        drawLegend(doc, shown, total, x + RING + 5, y + (h - legendH) / 2 + 3.4, w - RING - 5)
      }
      y += h + 2
    } else if (total) {
      if (!measure) {
        const usable = w - 0.6 * (shown.length - 1)
        let cx = x
        for (const p of shown) {
          const pw = (usable * p.value) / total
          fill(doc, partColor(p.tone))
          doc.rect(cx, y, pw, 5, 'F')
          cx += pw + 0.6
        }
        drawLegend(doc, shown, total, x, y + 9.5, w)
      }
      y += 9.5 + legendH
    }
  } else if (!chart.bars.length) {
    line('Nothing to show yet.')
  } else if (chart.type !== 'bar') {
    y += plot(doc, chart, x, y, w, measure)
    if (chart.note) line(chart.note)
  } else {
    const max = Math.max(...chart.bars.map((b) => b.value))
    const barX = x + labelW
    const barMax = w - labelW - valueW
    const rows = barRows(doc, chart, labelW)
    const start = y
    rows.forEach((row, i) => {
      if (!measure) {
        const mid = y + row.h / 2
        doc.setFont(SANS, 'normal'); doc.setFontSize(8); ink(doc, COLORS.text)
        row.lines.forEach((l, k) => doc.text(l, barX - 2, mid + 1 + (k - (row.lines.length - 1) / 2) * LINE_H, { align: 'right' }))
        const len = Math.max(0.8, (barMax * chart.bars[i].value) / max)
        fill(doc, COLORS.chart)
        const r = Math.min(0.9, len / 2)
        // Square at the axis, rounded at the value end.
        doc.roundedRect(barX + len - 2 * r, mid - BAR_H / 2, 2 * r, BAR_H, r, r, 'F')
        doc.rect(barX, mid - BAR_H / 2, len - r, BAR_H, 'F')
        doc.text(chart.bars[i].value.toLocaleString('en-US'), barX + len + 1.5, mid + 1)
      }
      y += row.h
    })
    if (!measure) {
      doc.setDrawColor(COLORS.hairline[0], COLORS.hairline[1], COLORS.hairline[2]); doc.setLineWidth(0.2)
      doc.line(barX, start, barX, y)
    }
    if (chart.note) { y += 1; line(chart.note) }
  }
  return y - top
}

/** Height of the first row of charts, to keep a title with it. */
export function firstRowHeight(rd: ReportDoc, charts: Chart[]): number {
  const w = (rd.contentWidth - GAP) / 2
  return Math.max(0, ...charts.slice(0, 2).map((c) => chartAt(rd.doc, c, 0, 0, w, true)))
}

export function drawCharts(rd: ReportDoc, charts: Chart[]): void {
  const doc = rd.doc as any
  const w = (rd.contentWidth - GAP) / 2
  for (let i = 0; i < charts.length; i += 2) {
    const pair = charts.slice(i, i + 2)
    const h = Math.max(...pair.map((c) => chartAt(doc, c, 0, 0, w, true)))
    rd.ensureSpace(h)
    pair.forEach((c, k) => chartAt(doc, c, rd.margin + k * (w + GAP), rd.y, w))
    rd.y += h + 6
  }
  rd.y += 4
  doc.setFont(SANS, 'normal'); doc.setFontSize(9.5); ink(doc, COLORS.text)
}
