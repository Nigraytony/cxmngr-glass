/**
 * OpenAI, through the Responses API. Current GPT models only support tools
 * there, and only Responses lets a model keep its reasoning between tool calls.
 */

const { ProviderError, httpError, providerFetch, getJson, readEvents, parseArguments } = require('./http')

const LABEL = 'OpenAI'
const BASE = 'https://api.openai.com/v1'
const REASONING_RE = /^(?:gpt-[5-9]|o\d)/

function toInputContent(content) {
  if (typeof content === 'string') return content
  return (content || []).map((b) => {
    if (b.type === 'text') return { type: 'input_text', text: b.text }
    const url = `data:${b.source.media_type};base64,${b.source.data}`
    if (b.type === 'image') return { type: 'input_image', image_url: url }
    return { type: 'input_file', filename: b.filename || 'document.pdf', file_data: url }
  })
}

async function readResponse(r, onToolStart) {
  if (!String(r.headers.get('content-type') || '').includes('text/event-stream')) return r.json()
  let final = null
  await readEvents(r, (ev) => {
    if (ev.type === 'response.output_item.added' && ev.item && ev.item.type === 'function_call') {
      if (onToolStart) onToolStart(ev.item.name)
    } else if (['response.completed', 'response.incomplete', 'response.failed'].includes(ev.type)) {
      final = ev.response
    } else if (ev.type === 'error') {
      throw httpError(LABEL, 500, { error: ev.error || ev })
    }
  })
  if (!final) throw new ProviderError('OpenAI closed the connection before finishing. Try again.', 502, 'NETWORK')
  return final
}

function open({ apiKey, model, system, messages, tools, signal, onToolStart }) {
  let input = messages.map((m) => ({ role: m.role, content: m.role === 'assistant' ? m.content : toInputContent(m.content) }))
  let last = []
  // Streaming keeps long calls alive, but OpenAI only allows it for some
  // models once the organisation is verified.
  let stream = true

  function request() {
    return providerFetch(LABEL, `${BASE}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        instructions: system.join('\n\n'),
        input,
        store: false,
        stream,
        ...(REASONING_RE.test(model) ? { include: ['reasoning.encrypted_content'] } : {}),
        ...(tools && tools.length ? {
          tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })),
        } : {}),
      }),
    }, (r) => readResponse(r, onToolStart), { signal })
  }

  return {
    async next() {
      let res
      try {
        res = await request()
      } catch (e) {
        if (!stream || !/verified to stream/i.test(e.message)) throw e
        stream = false
        res = await request()
      }
      if (res.status === 'failed') throw httpError(LABEL, 500, { error: res.error })
      last = Array.isArray(res.output) ? res.output : []
      const parts = last.filter((i) => i.type === 'message').flatMap((i) => i.content || [])
      const calls = last.filter((i) => i.type === 'function_call').map((i) => ({ id: i.call_id, name: i.name, ...parseArguments(i.arguments) }))
      const reason = res.status === 'incomplete' && res.incomplete_details ? res.incomplete_details.reason : ''
      const stop = reason === 'content_filter' || parts.some((p) => p.type === 'refusal') ? 'refusal'
        : reason ? 'length'
          : calls.length ? 'tools' : 'done'
      const text = parts.map((p) => (p.type === 'output_text' ? p.text : p.refusal || '')).filter(Boolean).join('\n').trim()
      const u = res.usage || {}
      const usage = { input: u.input_tokens || 0, cached: (u.input_tokens_details && u.input_tokens_details.cached_tokens) || 0, output: u.output_tokens || 0 }
      return { text, calls, stop, usage }
    },
    // Every output item goes back, reasoning included.
    addResults(results) {
      input = [...input, ...last, ...results.map((r) => ({ type: 'function_call_output', call_id: r.call.id, output: r.json }))]
    },
    askAgain(text) {
      const said = last.filter((i) => i.type === 'message').flatMap((i) => i.content || []).map((c) => c.text || '').join('\n').trim()
      input = [...input, ...(said ? [{ role: 'assistant', content: said }] : []), { role: 'user', content: text }]
    },
  }
}

const CHAT_RE = /^(?:gpt-(?:4o|4\.1|[5-9])|o[34])/
const OTHER_USE_RE = /audio|realtime|image|transcribe|tts|search|instruct|deep-research|codex|cyber|live/
const SNAPSHOT_RE = /-\d{4}-\d{2}-\d{2}$/

/** OpenAI lists every model it has with ids only, so keep the general chat ones. */
async function listModels(apiKey) {
  const data = await getJson(LABEL, `${BASE}/models`, { Authorization: `Bearer ${apiKey}` })
  const models = (data.data || []).filter((m) => CHAT_RE.test(m.id) && !OTHER_USE_RE.test(m.id))
  const ids = new Set(models.map((m) => m.id))
  return models
    .filter((m) => !(SNAPSHOT_RE.test(m.id) && ids.has(m.id.replace(SNAPSHOT_RE, ''))))
    .sort((a, b) => (b.created || 0) - (a.created || 0))
    .map((m) => ({ id: m.id, name: m.id }))
}

module.exports = { open, listModels }
