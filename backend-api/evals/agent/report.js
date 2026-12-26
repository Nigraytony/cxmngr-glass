/** Prices and the comparison report. */

const { PROVIDERS } = require('../../utils/ai')

const AREAS = ['equipment', 'template', 'job', 'care']

const plain = (id) => String(id).toLowerCase().replace(/^[^/]*\//, '').replace(/[._]/g, '-')

/** List prices per million tokens for "provider:model", from OpenRouter's public list. */
async function loadPrices(targets) {
  const list = await PROVIDERS.openrouter.listModels().catch(() => [])
  const prices = {}
  for (const t of targets) {
    const m = list.find((x) => (t.provider === 'openrouter' ? x.id === t.model : plain(x.id) === plain(t.model)))
    if (m && m.inputPrice != null && m.outputPrice != null) prices[t.name] = { input: m.inputPrice, output: m.outputPrice }
  }
  return prices
}

/** Dollars at list price, or null. Caching discounts are not counted, so the bill is usually lower. */
function cost(usage, price) {
  return price ? (usage.input * price.input + usage.output * price.output) / 1e6 : null
}

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0)
const money = (n) => (n == null ? 'unknown' : `$${n.toFixed(2)}`)
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ')

function summarize(name, results, price) {
  const scored = results.filter((r) => !r.error)
  const of = (list) => (list.length ? `${list.filter((r) => r.passed).length}/${list.length}` : '–')
  const usage = { input: sum(results, (r) => r.usage.input), cached: sum(results, (r) => r.usage.cached), output: sum(results, (r) => r.usage.output) }
  return {
    name,
    passed: of(scored),
    areas: AREAS.map((a) => of(scored.filter((r) => r.area === a))),
    errors: results.length - scored.length,
    medianSeconds: scored.length ? scored.map((r) => r.seconds).sort((a, b) => a - b)[Math.floor(scored.length / 2)] : 0,
    cost: cost(usage, price),
    usage,
  }
}

/** Cases that passed every time in the baseline and now don't. */
function regressions(baseline, current) {
  const out = []
  for (const [name, results] of Object.entries(current.results)) {
    const old = (baseline.results || {})[name] || []
    for (const id of new Set(results.map((r) => r.id))) {
      const was = old.filter((r) => r.id === id && !r.error)
      const now = results.filter((r) => r.id === id && !r.error)
      if (was.length && was.every((r) => r.passed) && now.some((r) => !r.passed)) out.push(`${name}: ${id}`)
    }
  }
  return out
}

function toMarkdown(data, baseline) {
  const rows = Object.entries(data.results).map(([name, results]) => summarize(name, results, data.prices[name]))
  const lines = [
    `# Agent evaluation, ${data.date.slice(0, 16).replace('T', ' ')} UTC`,
    '',
    `${data.cases} requests, ${data.repeat} time${data.repeat === 1 ? '' : 's'} each. A request passes only if every check on the project's records passes.`,
    '',
    '| Model | Passed | Equipment | Templates | Larger jobs | Judgement | Not scored | Typical time | Cost at list price |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.passed} | ${r.areas.join(' | ')} | ${r.errors} | ${r.medianSeconds} s | ${money(r.cost)} |`),
    '',
  ]
  if (baseline) {
    const worse = regressions(baseline, data)
    lines.push('## Compared with the baseline', '', ...(worse.length ? worse.map((w) => `- Now failing: ${w}`) : ['Nothing that passed before is failing now.']), '')
  }
  for (const [name, results] of Object.entries(data.results)) {
    const bad = results.filter((r) => !r.passed)
    lines.push(`## ${name}`, '')
    if (!bad.length) lines.push('Everything passed.', '')
    for (const r of bad) {
      lines.push(`### ${r.id}`, '')
      if (r.error) lines.push(`Not scored: ${r.error}`)
      for (const c of r.checks.filter((x) => !x.passed)) lines.push(`- ${cell(c.name)}${c.detail ? ` (found: ${cell(c.detail)})` : ''}`)
      lines.push('')
    }
  }
  return lines.join('\n')
}

module.exports = { loadPrices, cost, money, summarize, regressions, toMarkdown }
