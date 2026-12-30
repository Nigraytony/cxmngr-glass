/** Anthropic Claude, through the official SDK (Messages API). */

const Anthropic = require('@anthropic-ai/sdk')
const { CALL_TIMEOUT_MS, TIMEOUT_MESSAGE, ProviderError } = require('./http')

const MAX_TOKENS = 32000
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_EFFORT = EFFORTS.includes(process.env.AGENT_EFFORT) ? process.env.AGENT_EFFORT : 'high'

// Models from before adaptive thinking and effort.
const NO_ADAPTIVE_RE = /^claude-(?:2|3|instant|(?:opus|sonnet|haiku)-4(?:-[015])?(?:-\d{8})?$)/i
// Retired or superseded; projects still set to one move to the default.
const LEGACY_RE = /^claude-(?:2|3|instant|(?:opus|sonnet)-4(?:-[0-5])?(?:-\d{8})?$)/i
// Models that accept fallbacks: "default" (a refused request is retried on
// the model Anthropic recommends for it).
const FALLBACK_RE = /^claude-(?:fable-5-[12]|opus-5(?:-[56])?|sonnet-5-[56])$/
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

function requestOptions(model, effort = DEFAULT_EFFORT) {
  if (NO_ADAPTIVE_RE.test(model)) return {}
  return { thinking: { type: 'adaptive' }, output_config: { effort } }
}

function toContent(content) {
  if (!Array.isArray(content)) return content
  // `filename` is ours, for OpenAI; Anthropic rejects unknown fields.
  // eslint-disable-next-line no-unused-vars
  return content.map(({ filename, ...block }) => block)
}

// A request can run on more than one model (fallbacks), each billed at its own price.
function billedAttempts(message) {
  const u = message.usage || {}
  const attempts = u.iterations && u.iterations.length ? u.iterations : [u]
  return attempts.map((a) => ({
    model: a.model || message.model,
    input: a.input_tokens || 0,
    written: a.cache_creation_input_tokens || 0,
    cached: a.cache_read_input_tokens || 0,
    output: a.output_tokens || 0,
  }))
}

function toProviderError(e) {
  if (e instanceof ProviderError) return e
  if (e instanceof Anthropic.AuthenticationError) return new ProviderError('Anthropic rejected the API key. Check it in Project Settings → AI.', 502, 'BAD_KEY')
  if (e instanceof Anthropic.PermissionDeniedError) return new ProviderError('This Anthropic key isn\'t allowed to use the selected model.', 502, 'NO_ACCESS')
  if (e instanceof Anthropic.NotFoundError) return new ProviderError('Anthropic couldn\'t find the selected model. Pick another one in Project Settings → AI.', 502, 'NO_MODEL')
  if (e instanceof Anthropic.RateLimitError) return new ProviderError('Anthropic is rate-limiting requests. Wait a moment and try again.', 502, 'RATE_LIMIT')
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError(TIMEOUT_MESSAGE, 504, 'TIMEOUT')
  if (e instanceof Anthropic.APIConnectionError) return new ProviderError('Could not reach Anthropic. Check the connection and try again.', 502, 'NETWORK')
  if (e instanceof Anthropic.APIError) return new ProviderError(`Anthropic error${e.status ? ` (${e.status})` : ''}: ${e.message}`)
  return new ProviderError((e && e.message) || 'Anthropic request failed')
}

function open({ apiKey, model, system, messages, tools, signal, onToolStart, effort }) {
  const client = new Anthropic({ apiKey, timeout: CALL_TIMEOUT_MS, maxRetries: 2 })
  // Append-only: thinking blocks are only valid in the conversation that
  // produced them, so earlier turns are never edited.
  let convo = messages.map((m) => ({ role: m.role, content: toContent(m.content) }))
  let last = []

  return {
    async next() {
      const params = {
        model,
        max_tokens: MAX_TOKENS,
        // Static instructions first so tools + system stay a cacheable prefix.
        system: system.map((text) => ({ type: 'text', text })),
        messages: convo,
        cache_control: { type: 'ephemeral' },
        ...(tools && tools.length ? { tools } : {}),
        ...requestOptions(model, effort),
      }
      let message
      try {
        const stream = FALLBACK_RE.test(model)
          ? client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal })
          : client.messages.stream(params, { signal })
        if (onToolStart) {
          stream.on('streamEvent', (ev) => {
            if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') onToolStart(ev.content_block.name)
          })
        }
        message = await stream.finalMessage()
      } catch (e) {
        throw toProviderError(e)
      }
      last = message.content || []
      const calls = last.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }))
      const stop = message.stop_reason === 'refusal' ? 'refusal'
        : message.stop_reason === 'max_tokens' ? 'length'
          : calls.length ? 'tools' : 'done'
      const u = message.usage || {}
      const cached = u.cache_read_input_tokens || 0
      const usage = { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + cached, cached, output: u.output_tokens || 0, attempts: billedAttempts(message) }
      return { text: last.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), calls, stop, usage }
    },
    addResults(results) {
      convo = [...convo, { role: 'assistant', content: last }, {
        role: 'user',
        content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.call.id, content: r.json, ...(r.ok ? {} : { is_error: true }) })),
      }]
    },
    // The cut-off tool calls never ran: drop them (and the thinking that
    // belongs with them), keep complete text, and ask again.
    askAgain(text) {
      const kept = last.filter((b) => b.type === 'text' && b.text)
      convo = [...convo,
        { role: 'assistant', content: kept.length ? kept : [{ type: 'text', text: '(cut off)' }] },
        { role: 'user', content: [{ type: 'text', text }] }]
    },
  }
}

async function listModels(apiKey) {
  const client = new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 })
  const out = []
  try {
    for await (const m of client.models.list({ limit: 100 })) {
      if (!LEGACY_RE.test(m.id)) out.push({ id: m.id, name: m.display_name || m.id, contextWindow: m.max_input_tokens || null })
    }
  } catch (e) {
    throw toProviderError(e)
  }
  return out
}

module.exports = { open, listModels, requestOptions, legacy: LEGACY_RE }
