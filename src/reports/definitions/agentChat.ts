// An Agent chat as a PDF: who said what and when, with the replies' headings,
// lists and tables kept.
import type { Token, Tokens } from 'marked'
import { drawBrandHeading } from '../core/blocks'
import { ReportDoc } from '../core/frame'
import { drawTable } from '../core/table'
import { normalizePdfText, splitText } from '../core/text'
import { COLORS, MONO, SANS, setColor, SIZES } from '../core/tokens'
import { parseAgentMarkdown } from '../../utils/agentMarkdown'
import { appUrl, type ChatEntry } from '../../utils/agentTranscript'

interface Run { text: string; bold?: boolean; italic?: boolean; code?: boolean; href?: string }
type Style = Omit<Run, 'text'>

const LINE = 4.8
const INDENT = 6

function inlineRuns(tokens: Token[] | undefined, style: Style = {}): Run[] {
  return (tokens || []).flatMap((t): Run[] => {
    if (t.type === 'br') return [{ text: '\n' }]
    if (t.type === 'codespan') return [{ ...style, text: t.text, code: true }]
    const next = {
      ...style,
      ...(t.type === 'strong' && { bold: true }),
      ...(t.type === 'em' && { italic: true }),
      ...(t.type === 'link' && { href: appUrl(t.href) }),
    }
    const inner = (t as Tokens.Generic).tokens
    return inner?.length ? inlineRuns(inner, next) : [{ ...next, text: String((t as Tokens.Generic).text ?? t.raw) }]
  })
}

const plain = (tokens: Token[]) => inlineRuns(tokens).map((r) => r.text).join('')

/** Emoji and other signs the report font cannot draw. */
function printable(doc: any, text: string): string {
  const font = doc.internal.getFont()?.metadata
  const known = (ch: string) => !font?.characterToGlyph || /\s/.test(ch) || font.characterToGlyph(ch.codePointAt(0)) > 0
  return Array.from(text.replace(/[✅✔✓]/gu, (ch) => (known(ch) ? ch : 'Yes')).replace(/[❌✗✘]/gu, (ch) => (known(ch) ? ch : 'No')))
    .map((ch) => (known(ch) ? ch : /\p{L}/u.test(ch) ? '?' : ''))
    .join('')
}

export async function generateAgentChatPdf(entries: ChatEntry[], opts: { projectName: string; project?: any }): Promise<ArrayBuffer> {
  const rd = await ReportDoc.create({ title: 'Agent chat', footerLabel: 'Agent chat', project: opts.project, titleFontSize: 13 })
  const doc = rd.doc as any
  const right = rd.margin + rd.contentWidth

  const setRun = (r: Style, size: number) => {
    const style = r.bold ? (r.italic ? 'bolditalic' : 'bold') : r.italic ? 'italic' : 'normal'
    doc.setFont(r.code ? MONO : SANS, r.code ? 'normal' : style)
    doc.setFontSize(r.code ? size - 0.5 : size)
    if (r.href) doc.setTextColor(...COLORS.chart)
    else setColor(doc, 'text')
  }

  /** Print runs with word wrap between x and the right margin. */
  const drawRuns = (runs: Run[], x: number, size: number = SIZES.body) => {
    let cx = x
    let gap = false
    const newLine = () => { rd.y += LINE; rd.ensureSpace(LINE); cx = x; gap = false }
    rd.ensureSpace(LINE)
    for (const run of runs) {
      for (const part of run.text.split(/(\s+)/)) {
        if (!part) continue
        if (/^\s+$/.test(part)) {
          for (let i = part.split('\n').length; i > 1; i--) newLine()
          gap = cx > x
          continue
        }
        if (gap) setRun({}, size)
        const space = gap ? doc.getTextWidth(' ') : 0
        setRun(run, size)
        const word = printable(doc, normalizePdfText(part))
        if (!word) continue
        if (cx > x && cx + space + doc.getTextWidth(word) > right) newLine()
        else cx += space
        gap = false
        // A word longer than the line, such as a web address, is cut.
        const pieces = doc.getTextWidth(word) > right - x ? splitText(doc, word, right - x) : [word]
        pieces.forEach((piece, i) => {
          if (i) newLine()
          setRun(run, size)
          const w = doc.getTextWidth(piece)
          doc.text(piece, cx, rd.y)
          if (run.href) doc.link(cx, rd.y - 3.4, w, 4.4, { url: run.href })
          cx += w
        })
      }
    }
    rd.y += LINE
  }

  const drawMarkdownTable = (t: Tokens.Table) => {
    doc.setFont(SANS, 'normal')
    const text = (tokens: Token[]) => printable(doc, plain(tokens).split('\n').map(normalizePdfText).join('\n')).trim()
    const head = t.header.map((h) => text(h.tokens))
    const rows = t.rows.map((r) => Object.fromEntries(r.map((cell, i) => [String(i), text(cell.tokens)])))
    const columns = head.map((label, i) => {
      const longest = Math.max(label.length, ...rows.map((r) => (r[String(i)] || '').length))
      return { key: String(i), label, weight: Math.min(40, Math.max(8, longest)) }
    })
    rd.y -= 2
    rd.ensureSpace(18)
    drawTable(rd, { columns, rows })
    rd.y += 2
  }

  const drawBlocks = (tokens: Token[], x: number) => {
    for (const token of tokens) {
      const t = token as Tokens.Generic
      if (t.type === 'space' || t.type === 'def') continue
      if (t.type === 'heading') {
        rd.ensureSpace(14)
        rd.y += 1
        drawRuns(inlineRuns(t.tokens, { bold: true }), x, t.depth <= 2 ? SIZES.h2 : SIZES.h3)
        rd.y += 0.8
      } else if (t.type === 'list') {
        const list = token as Tokens.List
        list.items.forEach((item, i) => {
          rd.ensureSpace(LINE)
          setRun({}, SIZES.body)
          const box = item.task ? (item.checked ? '[x] ' : '[ ] ') : ''
          doc.text(list.ordered ? `${Number(list.start || 1) + i}.` : '•', x + 1, rd.y)
          drawItem(item.tokens.filter((part) => part.type !== 'checkbox'), x + INDENT, box)
        })
        rd.y += 1.6
      } else if (t.type === 'table') {
        drawMarkdownTable(token as Tokens.Table)
      } else if (t.type === 'code') {
        for (const line of String(t.text).split('\n')) drawRuns([{ text: line, code: true }], x + 2)
        rd.y += 1.6
      } else if (t.type === 'blockquote') {
        drawBlocks(t.tokens || [], x + 4)
      } else if (t.type === 'hr') {
        rd.ensureSpace(LINE)
        doc.setDrawColor(...COLORS.hairline)
        doc.setLineWidth(0.2)
        doc.line(x, rd.y - 1.5, right, rd.y - 1.5)
        rd.y += 3
      } else {
        drawRuns(t.tokens ? inlineRuns(t.tokens) : [{ text: String(t.text ?? t.raw) }], x)
        rd.y += 1.6
      }
    }
  }

  /** The item's own text sits next to its bullet; anything after it goes below. */
  const drawItem = (tokens: Token[], x: number, box: string) => {
    const [first, ...rest] = tokens
    const own = first && (first.type === 'text' || first.type === 'paragraph')
    const lead: Run[] = box ? [{ text: box }] : []
    if (own) drawRuns([...lead, ...inlineRuns((first as Tokens.Generic).tokens || [first])], x)
    else if (box || !tokens.length) drawRuns(lead, x)
    drawBlocks(own ? rest : tokens, x)
  }

  if (opts.projectName) drawBrandHeading(rd, opts.projectName, undefined, 13)
  for (const e of entries) {
    rd.ensureSpace(18)
    doc.setFont(SANS, 'bold')
    doc.setFontSize(SIZES.body)
    setColor(doc, 'heading')
    const who = printable(doc, normalizePdfText(e.who))
    doc.text(who, rd.margin, rd.y)
    const x = rd.margin + doc.getTextWidth(who) + 3
    doc.setFont(SANS, 'normal')
    doc.setFontSize(SIZES.caption)
    setColor(doc, 'muted')
    doc.text(normalizePdfText(e.when), x, rd.y)
    rd.y += 5.4
    if (e.fromAgent) drawBlocks(parseAgentMarkdown(e.text), rd.margin)
    else drawRuns([{ text: e.text.replace(/📎\s*/gu, '') }], rd.margin)
    for (const n of e.notes) drawRuns([{ text: n, italic: true }], rd.margin)
    rd.y += 1
    rd.ensureSpace(6)
    doc.setDrawColor(...COLORS.hairline)
    doc.setLineWidth(0.2)
    doc.line(rd.margin, rd.y - 2, right, rd.y - 2)
    rd.y += 4.5
  }
  return rd.output()
}
