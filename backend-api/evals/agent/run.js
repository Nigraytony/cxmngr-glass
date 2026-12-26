#!/usr/bin/env node
/** Score one or more models on the Agent's test requests. See README.md. */

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')
const mongoose = require('mongoose')

// A key only for this run; the test projects are deleted afterwards.
process.env.AI_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex')

const { PROVIDERS, parseProvider } = require('../../utils/ai')
const cases = require('./cases')
const { runCase } = require('./engine')
const { loadPrices, cost, money, toMarkdown } = require('./report')

const KEY_VARS = { claude: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY' }
// Always a throwaway database on this machine, whatever MONGODB_URI says.
const DB_URI = `mongodb://127.0.0.1:27017/cxma_agent_eval_${process.pid}`
const RESULTS_DIR = path.join(__dirname, 'results')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function positive(value, name) {
  const n = Number(value)
  if (!(n > 0)) fail(`--${name} must be a positive number.`)
  return n
}

function parseTarget(text) {
  const [head, ...rest] = String(text).split(':')
  const provider = parseProvider(head)
  if (!provider) fail(`Unknown provider "${head}". Use claude, openai, gemini or openrouter.`)
  const model = rest.join(':') || PROVIDERS[provider].defaultModel
  if (!model) fail('OpenRouter needs a model, e.g. openrouter:x-ai/grok-5')
  return { name: `${provider}:${model}`, provider, model }
}

async function main() {
  const { values: opt } = parseArgs({
    options: {
      model: { type: 'string', multiple: true, default: [] },
      case: { type: 'string', multiple: true, default: [] },
      repeat: { type: 'string', default: '1' },
      parallel: { type: 'string', default: '3' },
      budget: { type: 'string', default: '5' },
      baseline: { type: 'string' },
      list: { type: 'boolean', default: false },
    },
  })
  const chosen = opt.case.length ? cases.filter((c) => opt.case.includes(c.id) || opt.case.includes(c.area)) : cases
  if (!chosen.length) fail('No such case. Use --list to see them.')
  if (opt.list) {
    for (const c of chosen) console.log(`${c.area.padEnd(10)} ${c.id.padEnd(32)} ${c.title}`)
    return
  }
  if (!opt.model.length) fail('Choose a model, e.g. --model claude or --model gemini:gemini-3.8-flash')
  const targets = opt.model.map(parseTarget)
  for (const t of targets) if (!process.env[KEY_VARS[t.provider]]) fail(`Set ${KEY_VARS[t.provider]} to run ${t.name}.`)
  const repeat = Math.round(positive(opt.repeat, 'repeat'))
  const budget = positive(opt.budget, 'budget')
  const baseline = opt.baseline ? JSON.parse(fs.readFileSync(opt.baseline, 'utf8')) : null

  const prices = await loadPrices(targets)
  for (const t of targets) if (!prices[t.name]) console.warn(`No list price found for ${t.name}, so the budget cannot limit it.`)
  await mongoose.connect(DB_URI, { serverSelectionTimeoutMS: 5000 }).catch(() => fail('MongoDB is not running on this computer (127.0.0.1:27017).'))
  let interrupted = false
  process.on('SIGINT', () => {
    if (interrupted) process.exit(130)
    interrupted = true
    console.log('\nFinishing the requests in progress; press Ctrl+C again to quit now.')
  })

  const data = { date: new Date().toISOString(), cases: chosen.length, repeat, prices, results: Object.fromEntries(targets.map((t) => [t.name, []])) }
  const queue = []
  for (let i = 0; i < repeat; i++) for (const c of chosen) for (const t of targets) queue.push([t, c])
  const total = queue.length
  let done = 0
  let spent = 0
  let overBudget = false
  console.log(`${total} requests, stopping after about ${money(budget)} at list price.\n`)

  const worker = async () => {
    while (queue.length && !interrupted && !overBudget) {
      const [t, c] = queue.shift()
      // eslint-disable-next-line no-await-in-loop
      const r = await runCase(c, { ...t, apiKey: process.env[KEY_VARS[t.provider]] })
      data.results[t.name].push(r)
      spent += cost(r.usage, prices[t.name]) || 0
      if (spent >= budget) overBudget = true
      done += 1
      const mark = r.error ? 'ERROR' : r.passed ? 'pass ' : 'FAIL '
      const missed = r.error || r.checks.filter((x) => !x.passed).map((x) => x.name).join('; ')
      console.log(`${String(done).padStart(3)}/${total} ${mark} ${t.name}  ${c.id}  ${r.seconds}s${missed ? `  (${missed})` : ''}`)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.round(positive(opt.parallel, 'parallel')) }, worker))
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {})
    await mongoose.disconnect()
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  const file = path.join(RESULTS_DIR, data.date.slice(0, 19).replace(/:/g, '-'))
  const report = toMarkdown(data, baseline)
  fs.writeFileSync(`${file}.json`, JSON.stringify(data, null, 2))
  fs.writeFileSync(`${file}.md`, report)
  console.log(`\n${report.split('\n## ')[0]}`)
  if (queue.length) console.log(`${overBudget ? 'Budget reached' : 'Stopped'}: ${queue.length} requests were not run, so the scores are not complete.`)
  console.log(`Details: ${file}.md (what failed) and ${path.basename(file)}.json (full replies and steps)`)
}

main().then(() => process.exit(process.exitCode || 0), (e) => fail(e && (e.stack || e.message)))
