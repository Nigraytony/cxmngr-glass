const assert = require('assert')
const { runAgent } = require('../utils/agentRunner')
const { PROVIDERS, resolveModel, hasUsableKey, projectConnection, completeText, parseProvider, openConversation } = require('../utils/ai')

// No database and no network: fetch is replaced, and the tool the "model"
// calls does not exist, so it fails without touching anything.
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}
function events(list) {
  return new Response(list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

describe('AI providers', function () {
  this.timeout(15000)
  const realFetch = global.fetch
  let sent
  function mock(responses) {
    sent = []
    global.fetch = async (url, opts = {}) => {
      sent.push({ url: String(url), headers: new Headers(opts.headers), body: opts.body ? JSON.parse(opts.body) : null })
      const next = responses.shift()
      if (!next) throw new Error('unexpected extra request')
      return typeof next === 'function' ? next(sent[sent.length - 1]) : next
    }
  }
  afterEach(() => { global.fetch = realFetch })

  const run = (provider, model, extra = {}) => runAgent(provider, {
    apiKey: 'k', model, system: ['sys'], messages: [{ role: 'user', content: 'go' }], projectId: '64b000000000000000000001', loadAccess: async () => ({ can: async () => true }), ...extra,
  })

  // Provider trouble ends the run with an explanation; it does not throw.
  async function fails(result, pattern) {
    const r = await result
    assert.strictEqual(r.stopped, 'error')
    assert.match(r.message, pattern)
  }

  describe('OpenAI (Responses)', function () {
    const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc', summary: [] }
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'nope', arguments: '{"a":1}' }
    const done = { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] }] }

    it('sends reasoning back unchanged with the tool result', async function () {
      const statuses = []
      mock([
        events([
          { type: 'response.output_item.added', item: { type: 'function_call', name: 'create_task' } },
          { type: 'response.completed', response: { status: 'completed', output: [reasoning, call] } },
        ]),
        events([{ type: 'response.completed', response: done }]),
      ])
      const r = await run('openai', 'gpt-6.2-sol', { emit: (e) => { if (e.type === 'status') statuses.push(e.text) } })
      assert.strictEqual(r.message, 'Done')
      assert.match(sent[0].url, /\/v1\/responses$/)
      assert.strictEqual(sent[0].body.store, false)
      assert.strictEqual(sent[0].body.tools[0].strict, false)
      assert.strictEqual(sent[0].body.temperature, undefined)
      assert.deepStrictEqual(sent[1].body.input.slice(1, 3), [reasoning, call])
      assert.strictEqual(sent[1].body.input[3].type, 'function_call_output')
      assert.strictEqual(sent[1].body.input[3].call_id, 'call_1')
      assert.ok(statuses.includes('Preparing: Created task…'))
    })

    it('does not run a tool call whose JSON is broken', async function () {
      mock([
        events([{ type: 'response.completed', response: { status: 'completed', output: [{ ...call, name: 'delete_task', arguments: '{"id":"64b' }] } }]),
        events([{ type: 'response.completed', response: done }]),
      ])
      const r = await run('openai', 'gpt-6.2-sol')
      assert.strictEqual(r.toolResults[0].success, false)
      assert.match(r.toolResults[0].error, /not valid JSON/)
    })

    it('falls back to a plain response when the account may not stream', async function () {
      mock([json({ error: { message: 'Your organization must be verified to stream this model.' } }, 400), json(done)])
      assert.strictEqual((await run('openai', 'gpt-6.2-sol')).message, 'Done')
      assert.strictEqual(sent[1].body.stream, false)
    })

    it('stops with an explanation when every answer is cut off', async function () {
      const cut = () => events([{ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [call] } }])
      mock([cut(), cut(), cut()])
      const r = await run('openai', 'gpt-6.2-sol')
      assert.strictEqual(r.toolResults.length, 0)
      assert.match(r.message, /length limit/)
    })
  })

  it('Gemini: returns signed parts untouched and echoes the call id', async function () {
    const parts = [{ text: 'hm', thought: true }, { functionCall: { id: 'g1', name: 'nope', args: {} }, thoughtSignature: 'sig' }]
    mock([
      json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }] }),
      json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Done' }] } }] }),
    ])
    assert.strictEqual((await run('gemini', 'gemini-3.8-flash')).message, 'Done')
    assert.strictEqual(sent[0].headers.get('x-goog-api-key'), 'k')
    assert.ok(!sent[0].url.includes('key='), 'key stays out of the URL')
    assert.deepStrictEqual(sent[1].body.contents[1].parts, parts)
    assert.strictEqual(sent[1].body.contents[2].parts[0].functionResponse.id, 'g1')
  })

  it('OpenRouter: keeps reasoning_details and refuses hosts that collect data', async function () {
    const message = { role: 'assistant', content: null, reasoning_details: [{ type: 'reasoning.encrypted', data: 'x' }], tool_calls: [{ id: 'c1', type: 'function', function: { name: 'nope', arguments: '{}' } }] }
    mock([
      json({ choices: [{ finish_reason: 'tool_calls', message }] }),
      json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Done' } }] }),
    ])
    assert.strictEqual((await run('openrouter', 'x-ai/some-model')).message, 'Done')
    assert.deepStrictEqual(sent[0].body.provider, { data_collection: 'deny' })
    assert.deepStrictEqual(sent[1].body.messages[2], message)
    assert.strictEqual(sent[1].body.messages[3].tool_call_id, 'c1')
  })

  it('OpenRouter: reports an error that arrives inside a 200 response', async function () {
    mock([json({ error: { code: 402, message: 'Insufficient credits' } })])
    await fails(run('openrouter', 'a/b'), /out of credit/)
  })

  it('Claude: replays thinking blocks and asks for refusal fallbacks', async function () {
    const stream = (blocks, stop) => events([
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      ...blocks.flatMap(([start, delta], index) => [
        { type: 'content_block_start', index, content_block: start }, { type: 'content_block_delta', index, delta }, { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ])
    mock([
      stream([
        [{ type: 'thinking', thinking: '', signature: '' }, { type: 'signature_delta', signature: 'sig' }],
        [{ type: 'tool_use', id: 't1', name: 'nope', input: {} }, { type: 'input_json_delta', partial_json: '{"a":1}' }],
      ], 'tool_use'),
      stream([[{ type: 'text', text: '' }, { type: 'text_delta', text: 'Done' }]], 'end_turn'),
    ])
    assert.strictEqual((await run('claude', 'claude-opus-5-6')).message, 'Done')
    assert.strictEqual(sent[0].body.fallbacks, 'default')
    const replayed = sent[1].body.messages[1].content
    assert.strictEqual(replayed[0].type, 'thinking')
    assert.strictEqual(replayed[0].signature, 'sig')
    assert.deepStrictEqual(replayed[1].input, { a: 1 })
    assert.strictEqual(sent[1].body.messages[2].content[0].is_error, true)
  })

  it('counts tokens the same way for every provider', async function () {
    const messages = [{ role: 'user', content: 'x' }]
    const cases = [
      ['openai', json({ status: 'completed', output: [], usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 7 } })],
      ['gemini', json({ candidates: [], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 5, thoughtsTokenCount: 2 } })],
      ['openrouter', json({ choices: [], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens: 7 } })],
      ['claude', events([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, cache_creation_input_tokens: 50, cache_read_input_tokens: 40, output_tokens: 1 } } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } },
        { type: 'message_stop' },
      ])],
    ]
    for (const [provider, response] of cases) {
      mock([response])
      // eslint-disable-next-line no-await-in-loop
      const reply = await openConversation(provider, { apiKey: 'k', model: 'claude-haiku-4-5', system: ['s'], messages }).next()
      const { attempts, ...usage } = reply.usage
      assert.deepStrictEqual(attempts, provider === 'claude' ? [{ model: 'm', input: 10, written: 50, cached: 40, output: 7 }] : undefined)
      assert.deepStrictEqual(usage, { input: 100, cached: 40, output: 7 }, provider)
    }
  })

  describe('errors', function () {
    it('retries a rate limit, then succeeds', async function () {
      mock([
        json({ error: { message: 'slow down' } }, 429, { 'retry-after': '0.01' }),
        json({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
      ])
      assert.strictEqual(await completeText({ provider: 'gemini', apiKey: 'k', model: 'm', system: ['s'], messages: [{ role: 'user', content: 'x' }] }), 'OK')
    })

    it('explains a bad key and an empty account without retrying', async function () {
      mock([json({ error: { message: 'Incorrect API key provided' } }, 401)])
      await fails(run('openai', 'm'), /rejected the API key/)
      mock([json({ error: { code: 'insufficient_quota', message: 'quota' } }, 429)])
      await fails(run('openai', 'm'), /out of credit/)
    })

    it('stops quietly when the user leaves', async function () {
      const c = new AbortController()
      let aborted = false
      global.fetch = (_u, o) => new Promise((_r, reject) => {
        o.signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })))
        setTimeout(() => { aborted = true; c.abort() }, 10)
      })
      assert.strictEqual((await run('gemini', 'm', { signal: c.signal, isAborted: () => aborted })).stopped, 'aborted')
    })
  })

  describe('model lists', function () {
    it('keeps only OpenAI chat models and drops dated copies', async function () {
      mock([json({ data: [
        { id: 'gpt-6-luna', created: 2 }, { id: 'gpt-6.3-astra', created: 3 }, { id: 'gpt-6.3-astra-2026-11-01', created: 3 },
        { id: 'gpt-4o-audio-preview', created: 1 }, { id: 'text-embedding-3-large', created: 1 }, { id: 'gpt-image-2', created: 1 },
      ] })])
      assert.deepStrictEqual((await PROVIDERS.openai.listModels('k')).map((m) => m.id), ['gpt-6.3-astra', 'gpt-6-luna'])
    })

    it('keeps only Gemini text models', async function () {
      const gen = ['generateContent']
      mock([
        json({ models: [{ name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: gen }, { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: gen }], nextPageToken: 'p2' }),
        json({ models: [{ name: 'models/gemini-4-carbon', supportedGenerationMethods: gen }, { name: 'models/gemma-4', supportedGenerationMethods: gen }] }),
      ])
      assert.deepStrictEqual((await PROVIDERS.gemini.listModels('k')).map((m) => m.id), ['gemini-4-carbon', 'gemini-3.8-flash'])
    })

    it('shows OpenRouter prices per million tokens and hides batch and free variants', async function () {
      mock([json({ data: [{ id: 'a/b', name: 'B', pricing: { prompt: '0.000004', completion: '0.00002' } }, { id: 'a/b:batch' }, { id: 'a/c:free' }] })])
      const list = await PROVIDERS.openrouter.listModels()
      assert.strictEqual(list.length, 1)
      assert.strictEqual(list[0].inputPrice, 4)
      assert.strictEqual(list[0].outputPrice, 20)
    })
  })

  describe('project keys', function () {
    it('never uses a key saved for a different provider', function () {
      assert.strictEqual(hasUsableKey({ provider: 'claude', hasKey: true, keyProvider: 'openai' }), false)
      assert.strictEqual(hasUsableKey({ provider: 'claude', hasKey: true, keyProvider: 'claude' }), true)
      assert.strictEqual(hasUsableKey({ provider: 'claude', hasKey: true }), true, 'keys saved before keyProvider existed')
    })

    it('does not fall back to a company key', function () {
      const old = process.env.ANTHROPIC_API_KEY
      process.env.ANTHROPIC_API_KEY = 'company-key'
      try {
        assert.throws(() => projectConnection({ provider: 'claude', enabled: true }), (e) => e.code === 'AI_NOT_CONFIGURED' && /own Anthropic Claude API key/.test(e.message))
      } finally {
        if (old === undefined) delete process.env.ANTHROPIC_API_KEY
        else process.env.ANTHROPIC_API_KEY = old
      }
    })

    it('knows its providers and moves retired models to the default', function () {
      assert.strictEqual(parseProvider('Anthropic'), 'claude')
      assert.strictEqual(parseProvider('constructor'), null)
      assert.strictEqual(resolveModel('gemini', 'gemini-2.0-flash'), 'gemini-3.8-flash')
      assert.strictEqual(resolveModel('claude', 'claude-haiku-4-5'), 'claude-haiku-4-5')
      assert.strictEqual(resolveModel('openrouter', ''), '')
    })
  })
})
