import { describe, expect, it } from 'vitest'
import { COLORS } from './tokens'
import { headTint, REPORT_THEMES, withReportTheme } from './themes'

const luminance = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const onWhite = (h: string) => 1.05 / (luminance(h) + 0.05)

describe('report themes', () => {
  it('applies while generating and always returns to the standard colors', async () => {
    const before = JSON.stringify(COLORS)
    await withReportTheme('navy', async () => {
      expect(COLORS.accent).toEqual([30, 58, 95])
      expect(headTint(1, 2, 3)).toEqual(COLORS.headerTint)
    })
    expect(JSON.stringify(COLORS)).toBe(before)
    await expect(withReportTheme('forest', async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(JSON.stringify(COLORS)).toBe(before)
    expect(headTint(1, 2, 3)).toEqual([1, 2, 3])
    await withReportTheme('no-such-theme', async () => { expect(JSON.stringify(COLORS)).toBe(before) })
  })

  it('keeps white text on the band and chart bars on paper readable', () => {
    for (const t of REPORT_THEMES) {
      expect(onWhite(t.accent), t.key).toBeGreaterThan(7)
      expect(onWhite(t.chart), t.key).toBeGreaterThan(3)
    }
  })
})
