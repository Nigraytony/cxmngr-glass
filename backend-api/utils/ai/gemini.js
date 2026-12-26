/** Google Gemini, through generateContent. */

const { ProviderError, postJson, getJson } = require('./http')

const LABEL = 'Google'
const BASE = 'https://generativelanguage.googleapis.com/v1beta'
const REFUSALS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION'])

function toParts(content) {
  if (typeof content === 'string') return [{ text: content }]
  return (content || []).map((b) => (
    b.type === 'text' ? { text: b.text } : { inlineData: { mimeType: b.source.media_type, data: b.source.data } }
  ))
}

function open({ apiKey, model, system, messages, tools, signal }) {
  let contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toParts(m.content) }))
  let last = []

  return {
    async next() {
      const data = await postJson(LABEL, `${BASE}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, {
        systemInstruction: { parts: [{ text: system.join('\n\n') }] },
        contents,
        ...(tools && tools.length ? {
          tools: [{
            functionDeclarations: tools.map((t) => {
              const { required, ...schema } = t.input_schema
              const hasInputs = Object.keys(schema.properties || {}).length > 0
              return {
                name: t.name,
                description: t.description,
                // Gemini rejects an object with no properties and an empty `required`.
                ...(hasInputs ? { parameters: { ...schema, ...(required && required.length ? { required } : {}) } } : {}),
              }
            }),
          }],
        } : {}),
      }, { signal })
      const u = data.usageMetadata || {}
      const usage = { input: u.promptTokenCount || 0, cached: u.cachedContentTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) }
      if (data.promptFeedback && data.promptFeedback.blockReason) return { text: '', calls: [], stop: 'refusal', usage }
      const candidate = (data.candidates && data.candidates[0]) || {}
      const finish = candidate.finishReason || ''
      last = (candidate.content && candidate.content.parts) || []
      const text = last.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim()
      const calls = last.filter((p) => p.functionCall).map((p, i) => ({
        id: p.functionCall.id || `call-${i}`,
        geminiId: p.functionCall.id,
        name: p.functionCall.name,
        input: p.functionCall.args || {},
      }))
      if (/MALFORMED|UNEXPECTED_TOOL_CALL/.test(finish)) {
        throw new ProviderError('Gemini returned a tool call that could not be read. Try again, or pick a stronger model.', 502, 'BAD_TOOL_CALL')
      }
      const stop = REFUSALS.has(finish) ? 'refusal' : finish === 'MAX_TOKENS' ? 'length' : calls.length ? 'tools' : 'done'
      return { text, calls, stop, usage }
    },
    // Parts go back exactly as they came: Gemini checks the thought signatures.
    addResults(results) {
      contents = [...contents, { role: 'model', parts: last }, {
        role: 'user',
        parts: results.map((r) => ({
          functionResponse: { ...(r.call.geminiId ? { id: r.call.geminiId } : {}), name: r.call.name, response: { result: JSON.parse(r.json) } },
        })),
      }]
    },
    askAgain(text) {
      const kept = last.filter((p) => p.text && !p.thought)
      contents = [...contents, { role: 'model', parts: kept.length ? kept : [{ text: '(cut off)' }] }, { role: 'user', parts: [{ text }] }]
    },
  }
}

const OTHER_USE_RE = /tts|image|banana|embedding|live|audio|robotics|computer-use|transcri|translate/

async function listModels(apiKey) {
  const out = []
  let pageToken = ''
  do {
    // eslint-disable-next-line no-await-in-loop
    const data = await getJson(LABEL, `${BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { 'x-goog-api-key': apiKey })
    for (const m of data.models || []) {
      const id = String(m.name || '').replace(/^models\//, '')
      if (!/^gemini-/.test(id) || OTHER_USE_RE.test(id)) continue
      if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue
      out.push({ id, name: m.displayName || id, contextWindow: m.inputTokenLimit || null })
    }
    pageToken = data.nextPageToken || ''
  } while (pageToken)
  return out.sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))
}

module.exports = { open, listModels }
