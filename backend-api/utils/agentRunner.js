/**
 * CXMA Agent loop — provider-neutral tool execution plus one loop per provider.
 *
 * What changed from the first version (see routes/agent.js history):
 *  - Tool calls in one model turn run concurrently, except calls that touch
 *    the same record, which run in order (they read-modify-write it).
 *  - The model reads a compact view of each tool result (compactForModel);
 *    the UI still receives the full result for its cards and links.
 *  - No regex "hallucination guard". It fired on harmless wording ("I'd add…")
 *    and pushed the model into retries. The UI shows the real tool ledger,
 *    and the ledger is replayed into history so the next turn knows the truth.
 *  - Claude runs through the official SDK with streaming, adaptive thinking
 *    and an effort level; OpenAI no longer sends a temperature (current
 *    reasoning models reject it).
 *  - If the step budget runs out, the reply says so and lists what is done,
 *    so "continue" picks up cleanly.
 */

const Anthropic = require('@anthropic-ai/sdk')
const {
  getClaudeTools,
  getOpenAiTools,
  getGeminiTools,
  executeTool,
  compactForModel,
  getRecordLink,
  getRecordName,
  getToolLabel,
} = require('./agentTools')

// Small content tools mean more calls per build; a full template is ~10 calls
// but they arrive in 2–3 model turns because they run in parallel.
const MAX_MODEL_TURNS = Number(process.env.AGENT_MAX_TURNS) || 40
const MAX_TRUNCATION_RETRIES = 2
const CLAUDE_MAX_TOKENS = 32000
const PROVIDER_CALL_TIMEOUT_MS = Number(process.env.AGENT_PROVIDER_TIMEOUT_MS) || 600_000
const CLAUDE_EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'].includes(process.env.AGENT_EFFORT)
  ? process.env.AGENT_EFFORT
  : 'high'

const TRUNCATION_NUDGE =
  'Your previous response hit the output limit and was cut off. None of its tool calls ran. ' +
  'Redo the work in smaller calls — one checklist section or one functional test per call.'

const MUTATION_PREFIXES = ['create_', 'update_', 'delete_', 'add_', 'remove_', 'upsert_', 'set_', 'apply_']
function isMutation(name) {
  return MUTATION_PREFIXES.some((p) => String(name || '').startsWith(p))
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

function buildToolResultEntry(toolName, result) {
  const record = result && result.record ? result.record : null
  return {
    tool: toolName,
    label: getToolLabel(toolName),
    success: Boolean(result && result.success),
    record,
    records: (result && result.records) || null,
    count: result && result.count != null ? result.count : null,
    link: record ? getRecordLink(toolName, record, result) : null,
    name: (result && result.name) || (record ? getRecordName(record) : null),
    deleted: Boolean(result && result.deleted),
    error: (result && result.error) || null,
  }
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
  return `Running ${calls.length} actions…`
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
        result = await executeTool(call.name, call.input || {}, { projectId })
      } catch (e) {
        result = { success: false, error: (e && e.message) || 'Tool failed' }
      }
      const entry = buildToolResultEntry(call.name, result)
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
  if (!body) {
    const done = ledger.filter((t) => t.success && isMutation(t.tool)).length
    body = done ? `Done — ${done} change${done === 1 ? '' : 's'} made.` : 'Done.'
  }
  return deriveMood(body, ledger, stopped)
}

// ---------------------------------------------------------------------------
// Claude (Anthropic SDK)
// ---------------------------------------------------------------------------

// Models that take adaptive thinking + effort (Claude 4.6 and later).
const CLAUDE_ADAPTIVE_RE = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[678]|sonnet-4-6)/
// Models that accept server-side refusal fallbacks ("default" routing).
const CLAUDE_FALLBACK_RE = /^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

function claudeRequestOptions(model) {
  const opts = {}
  if (CLAUDE_ADAPTIVE_RE.test(model)) {
    opts.thinking = { type: 'adaptive' }
    opts.output_config = { effort: CLAUDE_EFFORT }
  }
  return opts
}

// Strip the non-standard `filename` we attach to document blocks for the
// OpenAI translator; Anthropic rejects unknown fields.
function sanitizeForClaude(content) {
  if (!Array.isArray(content)) return content
  return content.map((b) => {
    if (b && b.type === 'document') {
      // eslint-disable-next-line no-unused-vars
      const { filename, ...rest } = b
      return rest
    }
    return b
  })
}

async function runClaude({ apiKey, model, system, messages, projectId, emit, isAborted, signal }) {
  const client = new Anthropic({ apiKey, timeout: PROVIDER_CALL_TIMEOUT_MS, maxRetries: 2 })
  const useFallbacks = CLAUDE_FALLBACK_RE.test(model)
  const tools = getClaudeTools()
  const ledger = []
  let convo = messages.map((m) => ({ role: m.role, content: sanitizeForClaude(m.content) }))
  let text = ''
  let truncations = 0
  let stopped = 'max_turns'

  for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    if (emit) emit({ type: 'status', text: turn === 0 ? 'Thinking…' : 'Working…' })

    const params = {
      model,
      max_tokens: CLAUDE_MAX_TOKENS,
      // Static instructions first so tools + system stay a stable, cacheable prefix.
      system: system.map((textBlock) => ({ type: 'text', text: textBlock })),
      tools,
      messages: convo,
      cache_control: { type: 'ephemeral' },
      ...claudeRequestOptions(model),
    }
    const stream = useFallbacks
      ? client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal })
      : client.messages.stream(params, { signal })
    if (emit) {
      stream.on('streamEvent', (ev) => {
        if (ev && ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'tool_use') {
          emit({ type: 'status', text: `Preparing: ${getToolLabel(ev.content_block.name)}…` })
        }
      })
    }

    let message
    try {
      message = await stream.finalMessage()
    } catch (e) {
      if (isAborted && isAborted()) { stopped = 'aborted'; break }
      const err = new Error(claudeErrorMessage(e))
      err.status = 502
      throw err
    }

    const blocks = Array.isArray(message.content) ? message.content : []
    const turnText = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
    if (turnText) text = turnText
    const toolUses = blocks.filter((b) => b.type === 'tool_use')

    if (message.stop_reason === 'refusal') {
      stopped = 'refusal'
      text = text || 'I can\'t help with that request.'
      break
    }
    if (message.stop_reason === 'max_tokens' && truncations < MAX_TRUNCATION_RETRIES) {
      truncations++
      // Drop the cut-off tool calls (and the thinking that belongs with
      // them); keep any complete text, then ask for smaller steps.
      const kept = blocks.filter((b) => b.type === 'text' && b.text)
      convo = [
        ...convo,
        { role: 'assistant', content: kept.length ? kept : [{ type: 'text', text: '(cut off)' }] },
        { role: 'user', content: [{ type: 'text', text: TRUNCATION_NUDGE }] },
      ]
      continue
    }
    if (!toolUses.length) { stopped = null; break }

    convo = [...convo, { role: 'assistant', content: blocks }]
    const calls = toolUses.map((b) => ({ id: b.id, name: b.name, input: b.input }))
    const results = await runToolCalls(calls, { projectId, emit, ledger })
    convo = [...convo, {
      role: 'user',
      content: results.map((r) => ({
        type: 'tool_result',
        tool_use_id: r.call.id,
        content: r.modelJson,
        ...(r.result && r.result.success ? {} : { is_error: true }),
      })),
    }]
  }

  return { ...finishReply({ text, ledger, stopped }), toolResults: ledger, stopped }
}

function claudeErrorMessage(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check the key in Project Settings → AI.'
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key does not have access to the selected Claude model.'
  if (e instanceof Anthropic.NotFoundError) return 'The selected Claude model was not found. Pick another model in Project Settings → AI.'
  if (e instanceof Anthropic.RateLimitError) return 'The AI provider is rate-limiting requests. Wait a moment and try again.'
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'The AI provider took too long to respond. Try again, or split the request into smaller steps.'
  if (e instanceof Anthropic.APIError) return `Anthropic error${e.status ? ` (${e.status})` : ''}: ${e.message}`
  return (e && e.message) || 'AI provider error'
}

// ---------------------------------------------------------------------------
// OpenAI (Chat Completions) — kept on raw fetch until the Phase 2 provider layer
// ---------------------------------------------------------------------------

async function fetchJson(url, options, label, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROVIDER_CALL_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (signal) signal.addEventListener('abort', onAbort)
  try {
    const r = await fetch(url, { ...options, signal: controller.signal })
    const data = await r.json().catch(() => null)
    if (!r.ok) {
      const err = new Error((data && data.error && data.error.message) || `${label} error (${r.status})`)
      err.status = 502
      throw err
    }
    return data
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
      const err = new Error('The AI provider took too long to respond. Try again, or split the request into smaller steps.')
      err.status = 504
      throw err
    }
    throw e
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

function toOpenAiContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const b of content) {
    if (!b) continue
    if (b.type === 'text') parts.push({ type: 'text', text: asString(b.text) })
    else if (b.type === 'document' && b.source && b.source.data) {
      parts.push({ type: 'file', file: { filename: asString(b.filename) || 'document.pdf', file_data: `data:${b.source.media_type || 'application/pdf'};base64,${b.source.data}` } })
    } else if (b.type === 'image' && b.source && b.source.data) {
      parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type || 'image/png'};base64,${b.source.data}` } })
    }
  }
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text
  return parts
}

async function runOpenAi({ apiKey, model, system, messages, projectId, emit, isAborted, signal }) {
  const tools = getOpenAiTools()
  const ledger = []
  let convo = [
    { role: 'system', content: system.join('\n\n') },
    ...messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: toOpenAiContent(m.content) })),
  ]
  let text = ''
  let truncations = 0
  let stopped = 'max_turns'

  for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    if (emit) emit({ type: 'status', text: turn === 0 ? 'Thinking…' : 'Working…' })
    const data = await fetchJson('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, tools, messages: convo }),
    }, 'OpenAI', signal)
    const choice = data && data.choices && data.choices[0]
    const message = (choice && choice.message) || {}
    const finish = asString(choice && choice.finish_reason)
    if (message.content) text = asString(message.content).trim()
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []

    if (finish === 'length' && truncations < MAX_TRUNCATION_RETRIES) {
      truncations++
      convo = [...convo, { role: 'assistant', content: asString(message.content) || '(cut off)' }, { role: 'user', content: TRUNCATION_NUDGE }]
      continue
    }
    if (!toolCalls.length) { stopped = null; break }

    convo = [...convo, { role: 'assistant', content: message.content || null, tool_calls: toolCalls }]
    const calls = toolCalls.map((c) => {
      let input = {}
      try { input = JSON.parse(asString(c.function && c.function.arguments)) } catch (_) { input = {} }
      return { id: c.id, name: c.function && c.function.name, input }
    })
    const results = await runToolCalls(calls, { projectId, emit, ledger })
    convo = [...convo, ...results.map((r) => ({ role: 'tool', tool_call_id: r.call.id, content: r.modelJson }))]
  }
  return { ...finishReply({ text, ledger, stopped }), toolResults: ledger, stopped }
}

// ---------------------------------------------------------------------------
// Gemini (generateContent) — raw fetch until the Phase 2 provider layer
// ---------------------------------------------------------------------------

function toGeminiParts(content) {
  if (typeof content === 'string') return [{ text: content }]
  if (!Array.isArray(content)) return [{ text: '' }]
  const parts = []
  for (const b of content) {
    if (!b) continue
    if (b.type === 'text') parts.push({ text: asString(b.text) })
    else if ((b.type === 'document' || b.type === 'image') && b.source && b.source.data) {
      parts.push({ inline_data: { mime_type: b.source.media_type || (b.type === 'image' ? 'image/png' : 'application/pdf'), data: b.source.data } })
    }
  }
  return parts.length ? parts : [{ text: '' }]
}

async function runGemini({ apiKey, model, system, messages, projectId, emit, isAborted, signal }) {
  const tools = getGeminiTools()
  const ledger = []
  // Model turns are appended exactly as returned (including thought
  // signatures) — Gemini needs them back unchanged for multi-step tool use.
  let contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toGeminiParts(m.content) }))
  let text = ''
  let truncations = 0
  let stopped = 'max_turns'
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`

  for (let turn = 0; turn < MAX_MODEL_TURNS; turn++) {
    if (isAborted && isAborted()) { stopped = 'aborted'; break }
    if (emit) emit({ type: 'status', text: turn === 0 ? 'Thinking…' : 'Working…' })
    const data = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system.join('\n\n') }] }, tools, contents }),
    }, 'Gemini', signal)
    const candidate = data && data.candidates && data.candidates[0]
    const finish = asString(candidate && candidate.finishReason)
    const parts = (candidate && candidate.content && Array.isArray(candidate.content.parts)) ? candidate.content.parts : []
    const textParts = parts.filter((p) => p && p.text && !p.thought)
    if (textParts.length) text = textParts.map((p) => asString(p.text)).join('\n').trim()
    const fnCalls = parts.filter((p) => p && p.functionCall)

    if (finish === 'MAX_TOKENS' && truncations < MAX_TRUNCATION_RETRIES) {
      truncations++
      contents = [...contents, { role: 'model', parts: textParts.length ? textParts : [{ text: '(cut off)' }] }, { role: 'user', parts: [{ text: TRUNCATION_NUDGE }] }]
      continue
    }
    if (!fnCalls.length) { stopped = null; break }

    contents = [...contents, { role: 'model', parts }]
    const calls = fnCalls.map((p, i) => ({ id: `g${turn}-${i}`, name: p.functionCall.name, input: p.functionCall.args || {} }))
    const results = await runToolCalls(calls, { projectId, emit, ledger })
    contents = [...contents, {
      role: 'user',
      parts: results.map((r) => ({ functionResponse: { name: r.call.name, response: { result: JSON.parse(r.modelJson) } } })),
    }]
  }
  return { ...finishReply({ text, ledger, stopped }), toolResults: ledger, stopped }
}

// ---------------------------------------------------------------------------

function runAgent(provider, opts) {
  if (provider === 'claude') return runClaude(opts)
  if (provider === 'gemini') return runGemini(opts)
  return runOpenAi(opts)
}

module.exports = {
  runAgent,
  runToolCalls,
  serialKey,
  deriveMood,
  finishReply,
  claudeRequestOptions,
  isMutation,
  ASSISTANT_MOODS,
}
