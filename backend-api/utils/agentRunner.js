/**
 * CXMA Agent loop — one loop for every provider (adapters live in utils/ai).
 *
 *  - Tool calls in one model turn run concurrently, except calls that touch
 *    the same record, which run in order (they read-modify-write it).
 *  - Every call is checked against the rights of the person who asked
 *    (agentPermissions), read afresh for each turn.
 *  - The model reads a compact view of each tool result (compactForModel);
 *    the UI gets a step describing what changed (agentSteps).
 *  - The step ledger is replayed into history so the next turn knows what
 *    really happened.
 *  - For longer jobs the model keeps a checklist (update_plan, agentPlan). If
 *    it finishes with items open, it is asked once to complete them.
 *  - A provider failure or a stop still returns what was done so far.
 *  - If the step budget runs out, the reply says so, so "continue" picks up
 *    cleanly.
 */

const {
  getClaudeTools,
  executeTool,
  countKind,
  compactForModel,
  getToolLabel,
} = require('./agentTools')
const { buildStep, isMutation } = require('./agentSteps')
const { PLAN_TOOL, normalizePlan, unfinishedSteps } = require('./agentPlan')
const { openConversation } = require('./ai')
const { toolProblem, allowedTools, planRoom } = require('./agentPermissions')

// Small content tools mean more calls per build; a full template is ~10 calls
// but they arrive in 2–3 model turns because they run in parallel.
const MAX_MODEL_TURNS = Number(process.env.AGENT_MAX_TURNS) || 80
const MAX_TRUNCATION_RETRIES = 2

const TRUNCATION_NUDGE =
  'Your previous response hit the output limit and was cut off. None of its tool calls ran. ' +
  'Redo the work in smaller calls — one checklist section or one functional test per call.'

function unfinishedNudge(plan) {
  return `Your checklist still has open items: ${unfinishedSteps(plan).map((s) => s.title).join('; ')}. ` +
    'Do them now. If one is already done, mark it done with update_plan; if one is blocked or needs the user\'s decision, leave it open and say why. ' +
    'Then give your complete final reply; it replaces your previous one.'
}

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
 * `calls`, each with the compact JSON the model should read. Once aborted, no
 * further call starts; those have no result.
 * `loadAccess` reads what the person may do; without it nothing is allowed.
 */
async function runToolCalls(calls, { projectId, loadAccess, emit, ledger, isAborted }) {
  const work = calls.filter((c) => c.name !== PLAN_TOOL.name)
  if (emit && work.length) emit({ type: 'status', text: statusFor(work) })
  const groups = new Map()
  calls.forEach((call, i) => {
    const key = serialKey(call, i)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(i)
  })
  const results = new Array(calls.length)
  const access = work.length && loadAccess ? await loadAccess() : null
  const takeRoom = access && access.project ? planRoom(access.project, (kind) => countKind(kind, projectId)) : null
  await Promise.all([...groups.values()].map(async (indexes) => {
    for (const i of indexes) {
      const call = calls[i]
      if (isAborted && isAborted()) continue
      if (call.name === PLAN_TOOL.name) {
        const plan = call.invalid ? [] : normalizePlan(call.input)
        if (plan.length && emit) emit({ type: 'plan', plan })
        const result = plan.length ? { success: true } : { success: false, error: 'steps must be a list of { title, status }.' }
        results[i] = { call, result, modelJson: JSON.stringify(result) }
        continue
      }
      let result
      try {
        if (call.invalid) {
          result = { success: false, error: 'The input was not valid JSON, so nothing ran. Send the call again with complete JSON.' }
        } else {
          // eslint-disable-next-line no-await-in-loop
          const problem = await toolProblem(access, call.name, call.input || {})
          // eslint-disable-next-line no-await-in-loop
          result = problem ? { success: false, error: problem } : await executeTool(call.name, call.input || {}, { projectId, access, takeRoom })
        }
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
  else if (stopped === 'error') mood = 'sad'
  else if (stopped) mood = 'working'
  else if (failed && !ok) mood = 'sad'
  else if (failed) mood = 'surprised'
  else if (ok >= 10) mood = 'celebrating'
  else if (ok > 0) mood = 'happy'
  else if (/\?\s*$/.test(message)) mood = 'thinking'
  return { message, mood }
}

function changesDone(ledger) {
  const done = ledger.filter((t) => t.success && isMutation(t.tool)).length
  return `${done} change${done === 1 ? '' : 's'}`
}

function finishReply({ text, ledger, stopped, error }) {
  let body = asString(text).trim()
  const add = (note) => { body = `${body}\n\n_${note}_`.trim() }
  if (stopped === 'max_turns') {
    body = body || 'Still working.'
    add(`I reached my step limit for this message after ${changesDone(ledger)}. Reply "continue" and I'll pick up where I left off.`)
  }
  if (stopped === 'length') add('My answer kept hitting the model\'s length limit, so I stopped. Try a smaller request.')
  if (stopped === 'aborted') add(`Stopped after ${changesDone(ledger)}. Reply "continue" to finish the rest.`)
  if (stopped === 'error') add(`I had to stop after ${changesDone(ledger)}: ${error} Reply "continue" to pick up from here.`)
  if (!body) {
    const done = ledger.filter((t) => t.success && isMutation(t.tool)).length
    body = done ? `Done — ${done} change${done === 1 ? '' : 's'} made.` : 'Done.'
  }
  return deriveMood(body, ledger, stopped)
}

// ---------------------------------------------------------------------------
// The loop — the same for every provider (see utils/ai)
// ---------------------------------------------------------------------------

function newUsage() {
  return { calls: 0, input: 0, cached: 0, output: 0 }
}

/**
 * `ledger`, `plan` and `usage` carry over from an earlier attempt at the same
 * job; `ledger` and `usage` are updated in place.
 * Never throws for provider trouble: `stopped` is 'error' and the reply says why.
 */
async function runAgent(provider, { apiKey, meter, model, system, messages, projectId, loadAccess, emit, isAborted, signal, ledger = [], plan = [], usage = newUsage() }) {
  let currentPlan = plan
  const send = (ev) => {
    if (ev.type === 'plan') currentPlan = ev.plan
    if (emit) emit(ev)
  }
  const tools = await allowedTools(loadAccess ? await loadAccess() : null, getClaudeTools())
  const chat = openConversation(provider, {
    apiKey,
    meter,
    model,
    system,
    messages,
    tools: [...tools, PLAN_TOOL],
    signal,
    onToolStart: (name) => send({ type: 'status', text: name === PLAN_TOOL.name ? 'Updating the checklist…' : `Preparing: ${getToolLabel(name)}…` }),
  })
  let text = ''
  let truncations = 0
  let nudged = false
  let stopped = 'max_turns'
  let error = ''

  for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    send({ type: 'status', text: turn === 0 ? 'Thinking…' : 'Working…' })

    let reply
    try {
      reply = await chat.next()
    } catch (e) {
      if (isAborted && isAborted()) { stopped = 'aborted'; break }
      stopped = 'error'
      error = asString(e && e.message).trim() || 'The AI provider failed.'
      if (!/[.!?)]$/.test(error)) error += '.'
      break
    }
    usage.calls += 1
    for (const k of ['input', 'cached', 'output']) usage[k] += (reply.usage && reply.usage[k]) || 0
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
    if (!reply.calls.length) {
      // A question to the user is a fine place to pause; quietly leaving
      // items open is not.
      if (!nudged && unfinishedSteps(currentPlan).length && !/\?\s*$/.test(reply.text || '')) {
        nudged = true
        chat.askAgain(unfinishedNudge(currentPlan))
        continue
      }
      stopped = null
      break
    }

    const results = await runToolCalls(reply.calls, { projectId, loadAccess, emit: send, ledger, isAborted })
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    chat.addResults(results.map((r) => ({ call: r.call, json: r.modelJson, ok: Boolean(r.result && r.result.success) })))
  }

  return { ...finishReply({ text, ledger, stopped, error }), toolResults: ledger, plan: currentPlan, usage, stopped }
}

module.exports = {
  runAgent,
  newUsage,
  runToolCalls,
  serialKey,
  deriveMood,
  finishReply,
  isMutation,
  ASSISTANT_MOODS,
}
