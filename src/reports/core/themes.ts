// Report themes: a theme replaces the structural colors of the kit's tokens
// while one report is generated. Status colors (pass, fail, priority) keep
// their meaning and are the same in every theme.
import { COLORS, type ColorToken } from './tokens'

type RGB = [number, number, number]
const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB

export interface ReportTheme {
  key: string
  label: string
  /** Structure (cover band, table heads), highlight (rules), chart bars. */
  accent: string
  brand: string
  chart: string
  heading?: string
  headerTint?: string
  zebra?: string
}

/** The first theme is the standard cxma look and changes nothing. */
export const REPORT_THEMES: ReportTheme[] = [
  { key: 'slate', label: 'Slate & Emerald', accent: '#0f172a', brand: '#10b981', chart: '#059669' },
  { key: 'navy', label: 'Navy & Gold', accent: '#1e3a5f', brand: '#b7791f', chart: '#2f5d9b', heading: '#172b47', headerTint: '#e8eef6', zebra: '#f6f8fc' },
  { key: 'royal', label: 'Royal Blue', accent: '#1e40af', brand: '#0284c7', chart: '#2563eb', heading: '#1e3a8a', headerTint: '#e6edfd', zebra: '#f5f8ff' },
  { key: 'forest', label: 'Forest & Copper', accent: '#14532d', brand: '#b45309', chart: '#2f7d4f', heading: '#123f24', headerTint: '#e6f2ea', zebra: '#f5faf7' },
  { key: 'burgundy', label: 'Burgundy & Sand', accent: '#6b1f2e', brand: '#a47c48', chart: '#8e3b4b', heading: '#4f1722', headerTint: '#f6e9ec', zebra: '#fcf7f8' },
  { key: 'mono', label: 'Black & White', accent: '#1f1f1f', brand: '#737373', chart: '#525252', heading: '#111111', headerTint: '#eeeeee', zebra: '#f7f7f7' },
]

const THEMED: ColorToken[] = ['accent', 'brand', 'chart', 'heading', 'headerTint', 'zebra']
let themed = false

/** Generate a report in a theme; the standard colors return afterwards. */
export async function withReportTheme<T>(key: string | undefined, generate: () => Promise<T>): Promise<T> {
  const theme = REPORT_THEMES.find((t) => t.key === key)
  if (!theme || theme === REPORT_THEMES[0]) return generate()
  const before = Object.fromEntries(THEMED.map((k) => [k, COLORS[k]]))
  for (const k of THEMED) {
    const v = theme[k as keyof ReportTheme]
    if (v) COLORS[k] = hex(v)
  }
  themed = true
  try {
    return await generate()
  } finally {
    Object.assign(COLORS, before)
    themed = false
  }
}

/** A table-head tint: the given one, or the theme's in a themed report. */
export function headTint(r: number, g: number, b: number): RGB {
  return themed ? COLORS.headerTint : [r, g, b]
}
