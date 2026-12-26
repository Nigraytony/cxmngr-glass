/**
 * CXMA Agent loop — one loop for every provider (adapters live in utils/ai).
 *
 *  - Tool calls in one model turn run concurrently, except calls that touch
 *    the same record, which run in order (they read-modify-write it).
 *  - The model reads a compact view of each tool result (compactForModel);
 *    the UI gets a step describing what changed (agentSteps).
 *  - The step ledger is replayed into history so the next turn knows what
 *    really happened.
 *  - If the step budget runs out, the reply says so, so "continue" picks up
 *    cleanly.
 */

const {
  getClaudeTools,
  executeTool,
  compactForModel,
  getToolLabel,
} = require('./agentTools')
const { buildStep, isMutation } = require('./agentSteps')
const { openConversation } = require('./ai')

// Small content tools mean more calls per build; a full template is ~10 calls
// but they arrive in 2–3 model turns because they run in parallel.
const MAX_MODEL_TURNS = Number(process.env.AGENT_MAX_TURNS) || 40
const MAX_TRUNCATION_RETRIES = 2

const TRUNCATION_NUDGE =
  'Your previous response hit the output limit and was cut off. None of its tool calls ran. ' +
  'Redo the work in smaller calls — one checklist section or one functional test per call.'

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v))
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

// Calls that edit the same record must not run at the same time: each one
// loads the record, changes an array and saves it, so concurrent edits would
// overwrite each other.
function serialKey(call, index) {
  const input = call.input || {}
  if (call.name === 'apply_template_to_equipment') return 'apply_template_to_equipment'
  if (isMutation(call.name) && input.id) return `id:${input.id}`
  return `solo:${index}`
}

const STATUS_VERBS = {
  add_checklist_section: 'Adding checklist section',
  add_functional_test: 'Adding functional test',
  create_equipment_from_template: 'Creating equipment',
  apply_template_to_equipment: 'Applying template',
  create_template: 'Creating template',
  create_template_from_preset: 'Creating template',
}

function statusFor(calls) {
  if (calls.length === 1) {
    const c = calls[0]
    const verb = STATUS_VERBS[c.name] || getToolLabel(c.name)
    const what = (c.input && (c.input.title || c.input.name || c.input.tag)) || ''
    return `${verb}${what ? `: ${asString(what).slice(0, 60)}` : ''}…`
  }
  if (calls.every((c) => c.name === calls[0].name)) return `${STATUS_VERBS[calls[0].name] || getToolLabel(calls[0].name)} (${calls.length})…`
  return `Working on ${calls.length} steps…`
}

/**
 * Run one model turn's tool calls. Returns results in the same order as
 * `calls`, each with the compact JSON the model should read.
 */
async function runToolCalls(calls, { projectId, emit, ledger }) {
  if (emit && calls.length) emit({ type: 'status', text: statusFor(calls) })
  const groups = new Map()
  calls.forEach((call, i) => {
    const key = serialKey(call, i)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(i)
  })
  const results = new Array(calls.length)
  await Promise.all([...groups.values()].map(async (indexes) => {
    for (const i of indexes) {
      const call = calls[i]
      let result
      try {
        // eslint-disable-next-line no-await-in-loop
        result = call.invalid
          ? { success: false, error: 'The input was not valid JSON, so nothing ran. Send the call again with complete JSON.' }
          : await executeTool(call.name, call.input || {}, { projectId })
      } catch (e) {
        result = { success: false, error: (e && e.message) || 'Tool failed' }
      }
      const entry = buildStep(call.name, result, call.input || {})
      ledger.push(entry)
      if (emit) emit({ type: 'tool', entry })
      results[i] = { call, result, entry, modelJson: JSON.stringify(compactForModel(call.name, result)) }
    }
  }))
  return results
}

// ---------------------------------------------------------------------------
// Reply finishing: mood + an honest note when the run stopped early
// ---------------------------------------------------------------------------

const ASSISTANT_MOODS = ['neutral', 'thinking', 'working', 'happy', 'surprised', 'sad', 'celebrating']
const MOOD_LINE_RE = /\s*\[mood:\s*([a-z]+)\s*\]\s*$/i

// The avatar mood is derived from what happened instead of asking the model
// to append a tag. A tag the model writes anyway is stripped and honoured.
function deriveMood(text, ledger, stopped) {
  const raw = asString(text)
  const m = raw.match(MOOD_LINE_RE)
  const message = raw.replace(MOOD_LINE_RE, '').trim()
  if (m && ASSISTANT_MOODS.includes(m[1].toLowerCase())) return { message, mood: m[1].toLowerCase() }
  const mutations = ledger.filter((t) => isMutation(t.tool))
  const ok = mutations.filter((t) => t.success).length
  const failed = mutations.length - ok
  let mood = 'neutral'
  if (stopped === 'refusal') mood = 'sad'
  else if (stopped) mood = 'working'
  else if (failed && !ok) mood = 'sad'
  else if (failed) mood = 'surprised'
  else if (ok >= 10) mood = 'celebrating'
  else if (ok > 0) mood = 'happy'
  else if (/\?\s*$/.test(message)) mood = 'thinking'
  return { message, mood }
}

function stoppedNote(ledger) {
  const done = ledger.filter((t) => t.success && isMutation(t.tool)).length
  return `\n\n_I reached my step limit for this message after ${done} change${done === 1 ? '' : 's'}. Reply "continue" and I'll pick up where I left off._`
}

function finishReply({ text, ledger, stopped }) {
  let body = asString(text).trim()
  if (stopped === 'max_turns') body = (body || 'Still working.') + stoppedNote(ledger)
  if (stopped === 'length') body = `${body}\n\n_My answer kept hitting the model's length limit, so I stopped. Try a smaller request._`.trim()
  if (!body) {
    const done = ledger.filter((t) => t.success && isMutation(t.tool)).length
    body = done ? `Done — ${done} change${done === 1 ? '' : 's'} made.` : 'Done.'
  }
  return deriveMood(body, ledger, stopped)
}

// ---------------------------------------------------------------------------
// The loop — the same for every provider (see utils/ai)
// ---------------------------------------------------------------------------

async function runAgent(provider, { apiKey, model, system, messages, projectId, emit, isAborted, signal }) {
  const chat = openConversation(provider, {
    apiKey,
    model,
    system,
    messages,
    tools: getClaudeTools(),
    signal,
    onToolStart: emit ? (name) => emit({ type: 'status', text: `Preparing: ${getToolLabel(name)}…` }) : null,
  })
  const ledger = []
  let text = ''
  let truncations = 0
  let stopped = 'max_turns'

  for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    if (emit) emit({ type: 'status', text: turn === 0 ? 'Thinking…' : 'Working…' })

    let reply
    try {
      reply = await chat.next()
    } catch (e) {
      if (isAborted && isAborted()) { stopped = 'aborted'; break }
      throw e
    }
    if (reply.text) text = reply.text

    if (reply.stop === 'refusal') {
      stopped = 'refusal'
      text = text || 'I can\'t help with that request.'
      break
    }
    if (reply.stop === 'length') {
      if (truncations >= MAX_TRUNCATION_RETRIES) { stopped = 'length'; break }
      truncations++
      chat.askAgain(TRUNCATION_NUDGE)
      continue
    }
    if (!reply.calls.length) { stopped = null; break }

    const results = await runToolCalls(reply.calls, { projectId, emit, ledger })
    chat.addResults(results.map((r) => ({ call: r.call, json: r.modelJson, ok: Boolean(r.result && r.result.success) })))
  }

  return { ...finishReply({ text, ledger, stopped }), toolResults: ledger, stopped }
}

module.exports = {
  runAgent,
  runToolCalls,
  serialKey,
  deriveMood,
  finishReply,
  isMutation,
  ASSISTANT_MOODS,
}
