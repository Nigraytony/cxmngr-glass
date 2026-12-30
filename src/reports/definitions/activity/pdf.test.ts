import { afterEach, describe, it, expect, vi } from 'vitest'
import { ReportDoc } from '../../core/frame'
import { generateActivityReportPdf } from './pdf'
import { parseSessionsFromHtml, type ActivityReportModel } from './model'

function modelFor(html: string): ActivityReportModel {
  return {
    reportId: 'SV-01',
    eyebrow: 'SITE VISIT REPORT',
    title: 'Sample Project',
    subtitle: 'Site Visit #1',
    issuedDate: '1/2/2026',
    footerLabel: 'SV-01',
    runningTitle: 'Sample Project · SV-01',
    metaStrip: [],
    kpis: [],
    summaryItems: [],
    nextVisit: '',
    sessions: parseSessionsFromHtml(html),
    actionItems: [],
    issues: [],
    issueCounts: { high: 0, medium: 0, low: 0, fromWalk: 0, fromChecklists: 0 },
    observations: [],
    equipmentRows: [],
    remainingByTrade: [],
    photos: [],
    heroPhoto: null,
    attendees: [],
    revisionRows: [],
    preparedBy: '',
    reviewedBy: '',
  }
}

type Drawn = { text: string; x: number; y: number; width: number; style: string }

/** Everything the report draws with doc.text, in order. */
async function drawnText(html: string): Promise<Drawn[]> {
  const drawn: Drawn[] = []
  const create = ReportDoc.create.bind(ReportDoc)
  vi.spyOn(ReportDoc, 'create').mockImplementation(async (opts) => {
    const rd = await create(opts)
    const doc = rd.doc as any
    const text = doc.text.bind(doc)
    doc.text = (t: any, x: number, y: number, ...rest: any[]) => {
      drawn.push({ text: String(t), x, y, width: doc.getTextWidth(String(t)), style: doc.getFont().fontStyle })
      return text(t, x, y, ...rest)
    }
    return rd
  })
  await generateActivityReportPdf(modelFor(html), {
    sections: { minutes: true, issues: false, equipment: false, photos: false },
  })
  return drawn
}

/** The segments of the printed line that starts with the given text. */
function lineStarting(drawn: Drawn[], start: string): Drawn[] {
  const first = drawn.findIndex((d) => d.text.startsWith(start))
  expect(first).toBeGreaterThanOrEqual(0)
  const segs = [drawn[first]]
  for (const d of drawn.slice(first + 1)) {
    if (d.y !== segs[0].y) break
    segs.push(d)
  }
  return segs
}

describe('activity report PDF, styled text', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the spaces around bold and italic text in a sentence', async () => {
    const drawn = await drawnText('<h2>Topic</h2><p>Please <b>check valves</b> and <i>log readings</i> before Friday.</p>')
    const segs = lineStarting(drawn, 'Please')
    expect(segs.map((s) => s.text).join('')).toBe('Please check valves and log readings before Friday.')
    expect(segs.map((s) => [s.text.trim(), s.style])).toEqual([
      ['Please', 'normal'],
      ['check valves', 'bold'],
      ['and', 'normal'],
      ['log readings', 'italic'],
      ['before Friday.', 'normal'],
    ])
    // Each segment starts where the one before it ends, spaces included.
    segs.slice(1).forEach((s, i) => expect(s.x).toBeCloseTo(segs[i].x + segs[i].width, 3))
  })

  it('prints one space when both runs have one, and none where there is none', async () => {
    const drawn = await drawnText('<h2>Topic</h2><p>Check <b> valves </b> today, <i>please</i>.</p>')
    expect(lineStarting(drawn, 'Check').map((s) => s.text).join('')).toBe('Check valves today, please.')
  })

  it('does not start a wrapped line with a space', async () => {
    const drawn = await drawnText(`<h2>Topic</h2><p>${'Please <b>check valves</b> “daily” '.repeat(12)}</p>`)
    const from = drawn.findIndex((d) => d.text.startsWith('Please'))
    const lines = new Map<number, string>()
    for (const d of drawn.slice(from)) lines.set(d.y, (lines.get(d.y) || '') + d.text)
    const printed = [...lines.values()].filter((l) => /check|valves|daily/.test(l))
    expect(printed.length).toBeGreaterThan(1)
    printed.forEach((l) => expect(l).not.toMatch(/^\s/))
    expect(printed.map((l) => l.trim()).join(' ')).toBe('Please check valves "daily" '.repeat(12).trim())
  })
})
