/**
 * Shared HTTP for the AI provider adapters: one timeout, retries for passing
 * trouble (rate limits, overload) and error messages a project admin can act on.
 */

const CALL_TIMEOUT_MS = Number(process.env.AGENT_PROVIDER_TIMEOUT_MS) || 600_000
const MAX_ATTEMPTS = 3
const MAX_RETRY_WAIT_MS = 30_000
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 529])

class ProviderError extends Error {
  constructor(message, status = 502, code = '') {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.code = code
  }
}

const TIMEOUT_MESSAGE = 'The AI provider took too long to respond. Try again, or split the request into smaller steps.'

function httpError(label, status, body) {
  const detail = (body && body.error && (body.error.message || (typeof body.error === 'string' && body.error))) || ''
  const code = String((body && body.error && (body.error.code || body.error.status)) || '')
  if (status === 401 || /API key not valid|invalid.api.key/i.test(detail)) {
    return new ProviderError(`${label} rejected the API key. Check it in Project Settings → AI.`, 502, 'BAD_KEY')
  }
  if (status === 402 || code === 'insufficient_quota') {
    return new ProviderError(`The ${label} account is out of credit. Add credit with ${label}, then try again.`, 502, 'NO_CREDIT')
  }
  if (status === 403) return new ProviderError(`This ${label} key isn't allowed to use the selected model.${detail ? ` ${detail}` : ''}`, 502, 'NO_ACCESS')
  if (status === 404) return new ProviderError(`${label} couldn't serve the selected model. Pick another one in Project Settings → AI.${detail ? ` (${detail})` : ''}`, 502, 'NO_MODEL')
  if (status === 429) return new ProviderError(`${label} is rate-limiting requests. Wait a moment and try again.`, 502, 'RATE_LIMIT')
  return new ProviderError(`${label} error (${status})${detail ? `: ${detail}` : ''}`, 502, code)
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    if (signal) signal.addEventListener('abort', done)
  })
}

function retryDelay(response, attempt) {
  const after = Number(response.headers && response.headers.get('retry-after'))
  const base = after > 0 ? after * 1000 : 1000 * 2 ** attempt
  return Math.min(base, MAX_RETRY_WAIT_MS)
}

/**
 * fetch() and hand the successful response to `read`. The timeout and the
 * caller's abort signal cover reading the body as well as the headers.
 */
async function providerFetch(label, url, options, read, { signal, timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    signal.addEventListener('abort', onAbort)
  }
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  try {
    for (let attempt = 0; ; attempt++) {
      // eslint-disable-next-line no-await-in-loop
      const r = await fetch(url, { ...options, signal: controller.signal })
      // eslint-disable-next-line no-await-in-loop
      if (r.ok) return await read(r)
      // eslint-disable-next-line no-await-in-loop
      const err = httpError(label, r.status, await r.json().catch(() => null))
      if (!RETRY_STATUSES.has(r.status) || err.code === 'NO_CREDIT' || attempt >= MAX_ATTEMPTS - 1) throw err
      // eslint-disable-next-line no-await-in-loop
      await sleep(retryDelay(r, attempt), controller.signal)
    }
  } catch (e) {
    if (e instanceof ProviderError) throw e
    if (timedOut || (e && e.cause && /Timeout/.test(e.cause.name || ''))) throw new ProviderError(TIMEOUT_MESSAGE, 504, 'TIMEOUT')
    if (controller.signal.aborted) throw new ProviderError('The request was cancelled.', 499, 'ABORTED')
    throw new ProviderError(`Could not reach ${label}. Check the connection and try again.`, 502, 'NETWORK')
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

function postJson(label, url, headers, body, opts) {
  return providerFetch(label, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }, (r) => r.json(), opts)
}

function getJson(label, url, headers, opts) {
  return providerFetch(label, url, { headers }, (r) => r.json(), { timeoutMs: 20_000, ...opts })
}

/** Call `onEvent` with each JSON event of a Server-Sent Events response. */
async function readEvents(response, onEvent) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r/g, '')
    let end
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const data = buffer.slice(0, end).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
      buffer = buffer.slice(end + 2)
      if (data && data !== '[DONE]') onEvent(JSON.parse(data))
    }
  }
}

/** Parse a tool call's JSON arguments; `invalid` marks ones that must not run. */
function parseArguments(raw) {
  try {
    const input = JSON.parse(raw || '{}')
    if (input && typeof input === 'object' && !Array.isArray(input)) return { input }
  } catch (_) { /* reported below */ }
  return { input: {}, invalid: true }
}

module.exports = { CALL_TIMEOUT_MS, TIMEOUT_MESSAGE, ProviderError, httpError, providerFetch, postJson, getJson, readEvents, parseArguments }
