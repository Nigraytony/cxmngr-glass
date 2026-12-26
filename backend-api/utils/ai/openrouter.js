/** OpenRouter: one key for many vendors' models, in the Chat Completions format. */

const { httpError, postJson, getJson, parseArguments } = require('./http')

const LABEL = 'OpenRouter'
const BASE = 'https://openrouter.ai/api/v1'

function toContent(content) {
  if (typeof content === 'string') return content
  return (content || []).map((b) => {
    if (b.type === 'text') return { type: 'text', text: b.text }
    const url = `data:${b.source.media_type};base64,${b.source.data}`
    if (b.type === 'image') return { type: 'image_url', image_url: { url } }
    return { type: 'file', file: { filename: b.filename || 'document.pdf', file_data: url } }
  })
}

function open({ apiKey, model, system, messages, tools, signal }) {
  let convo = [
    { role: 'system', content: system.join('\n\n') },
    ...messages.map((m) => ({ role: m.role, content: toContent(m.content) })),
  ]
  let last = {}

  return {
    async next() {
      const data = await postJson(LABEL, `${BASE}/chat/completions`, { Authorization: `Bearer ${apiKey}` }, {
        model,
        messages: convo,
        // Client project data: only route to hosts that don't store or train on it.
        provider: { data_collection: 'deny' },
        ...(tools && tools.length ? {
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
        } : {}),
      }, { signal })
      const choice = (data.choices && data.choices[0]) || {}
      // A failure upstream can arrive in a 200 response.
      const error = data.error || choice.error
      if (error) throw httpError(LABEL, Number(error.code) || 502, { error })
      last = choice.message || {}
      const calls = (last.tool_calls || []).map((c) => ({ id: c.id, name: c.function.name, ...parseArguments(c.function.arguments) }))
      const stop = choice.finish_reason === 'content_filter' ? 'refusal'
        : choice.finish_reason === 'length' ? 'length'
          : calls.length ? 'tools' : 'done'
      const u = data.usage || {}
      const usage = { input: u.prompt_tokens || 0, cached: (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0, output: u.completion_tokens || 0 }
      return { text: String(last.content || '').trim(), calls, stop, usage }
    },
    // The message goes back whole: reasoning_details must not be changed.
    addResults(results) {
      convo = [...convo, last, ...results.map((r) => ({ role: 'tool', tool_call_id: r.call.id, content: r.json }))]
    },
    askAgain(text) {
      convo = [...convo, { role: 'assistant', content: last.content || '(cut off)' }, { role: 'user', content: text }]
    },
  }
}

function perMillion(price) {
  const n = Number(price)
  return n >= 0 ? Number((n * 1e6).toFixed(3)) : null
}

/** Models that can use tools. Batch variants can't chat; free ones collect data. */
async function listModels() {
  const data = await getJson(LABEL, `${BASE}/models?supported_parameters=tools`, {})
  return (data.data || [])
    .filter((m) => !/:(?:batch|free)$/.test(m.id))
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      contextWindow: m.context_length || null,
      inputPrice: m.pricing ? perMillion(m.pricing.prompt) : null,
      outputPrice: m.pricing ? perMillion(m.pricing.completion) : null,
    }))
}

module.exports = { open, listModels }
