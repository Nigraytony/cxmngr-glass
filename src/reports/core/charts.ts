// Charts drawn as real shapes and text (sharp in print, selectable), two
// across. One color per chart; every bar carries its number.
import type { ReportDoc } from './frame'
import type { Chart, ChartPart } from '../data/analytics'
import { normalizePdfText, splitText } from './text'
import { COLORS, SANS } from './tokens'

const GAP = 8
const BAR_H = 4
const LINE_H = 3.6

const ink = (doc: any, c: number[]) => doc.setTextColor(c[0], c[1], c[2])
const fill = (doc: any, c: number[]) => doc.setFillColor(c[0], c[1], c[2])

const partColor = (tone: ChartPart['tone']): number[] =>
  ({ good: COLORS.pass, bad: COLORS.fail, main: COLORS.chart, rest: COLORS.hairline })[tone]

type Row = { lines: string[]; h: number }

function barRows(doc: any, chart: Extract<Chart, { kind: 'bars' }>, labelW: number): Row[] {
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

  if (chart.kind === 'failed') {
    line('This data could not be loaded.')
  } else if (chart.kind === 'parts') {
    const total = chart.parts.reduce((a, p) => a + p.value, 0)
    line(chart.headline || 'Nothing to show yet.')
    if (total) {
      const shown = chart.parts.filter((p) => p.value > 0)
      if (!measure) {
        const usable = w - 0.6 * (shown.length - 1)
        let cx = x
        for (const p of shown) {
          const pw = (usable * p.value) / total
          fill(doc, partColor(p.tone))
          doc.rect(cx, y, pw, 5, 'F')
          cx += pw + 0.6
        }
      }
      y += 9.5
      for (const p of shown) {
        if (!measure) {
          fill(doc, partColor(p.tone)); doc.rect(x, y - 2.3, 2.6, 2.6, 'F')
          doc.setFont(SANS, 'normal'); doc.setFontSize(8); ink(doc, COLORS.text)
          doc.text(normalizePdfText(p.label), x + 4.5, y)
          doc.text(`${p.value.toLocaleString('en-US')} (${Math.round((p.value / total) * 100)}%)`, x + w, y, { align: 'right' })
        }
        y += 4.8
      }
    }
  } else if (!chart.bars.length) {
    line('Nothing to show yet.')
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
