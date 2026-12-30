/**
 * The AI providers a project can use, with its own key. Paid Premium projects
 * can use Cxma's instead: utils/aiAllowance.js, which also picks between them.
 *
 * An adapter's open() returns a conversation:
 *   next()            → { text, calls: [{ id, name, input, invalid? }], stop, usage }
 *                       stop: 'done' | 'tools' | 'length' | 'refusal'
 *                       usage: { input, cached, output } tokens; input includes cached.
 *                       Claude adds attempts: one entry per billed model, for its cost.
 *   addResults([{ call, json, ok }])  answer every call of the last turn
 *   askAgain(text)                    after stop 'length' or 'done'
 */

const { decryptString } = require('../encryption')
const { ProviderError } = require('./http')

const PROVIDERS = {
  claude: { label: 'Anthropic Claude', defaultModel: 'claude-opus-5-6', ...require('./claude') },
  openai: { label: 'OpenAI', defaultModel: 'gpt-6.2-sol', ...require('./openai') },
  // Shut down by Google.
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-3.8-flash', legacy: /^gemini-(?:1\.|2\.0-)/i, ...require('./gemini') },
  // No default: the project picks from OpenRouter's list.
  openrouter: { label: 'OpenRouter', defaultModel: '', ...require('./openrouter') },
}

const ALIASES = { anthropic: 'claude', google: 'gemini' }

/** Canonical provider name, or null for one we don't know. */
function parseProvider(v) {
  const p = String(v || '').trim().toLowerCase()
  const name = ALIASES[p] || p
  return Object.prototype.hasOwnProperty.call(PROVIDERS, name) ? name : null
}

function normalizeProvider(v) {
  return parseProvider(v) || 'openai'
}

/** The model to call: the project's choice, or the default if it has none or it was retired. */
function resolveModel(provider, chosen) {
  const { defaultModel, legacy } = PROVIDERS[provider]
  const model = String(chosen || '').trim()
  return !model || (legacy && legacy.test(model)) ? defaultModel : model
}

/** True when the saved key belongs to the provider the project now uses. */
function hasUsableKey(ai) {
  if (!ai || ai.hasKey !== true) return false
  // Keys saved before keyProvider existed belong to the current provider.
  return !ai.keyProvider || ai.keyProvider === normalizeProvider(ai.provider)
}

/** The project's own key, decrypted, with its provider and model; throws ProviderError with a code. */
function projectConnection(ai) {
  const provider = normalizeProvider(ai && ai.provider)
  if (!hasUsableKey(ai)) {
    throw new ProviderError(`This project needs its own ${PROVIDERS[provider].label} API key. A project admin can add one in Project Settings → AI.`, 501, 'AI_NOT_CONFIGURED')
  }
  const model = resolveModel(provider, ai.model)
  if (!model) throw new ProviderError('Choose a model in Project Settings → AI.', 501, 'AI_NO_MODEL')
  let apiKey
  try {
    apiKey = decryptString(ai.apiKey || {})
  } catch (_) {
    throw new ProviderError('The saved AI key could not be decrypted (check AI_ENCRYPTION_KEY).', 500, 'AI_ENCRYPTION_KEY_MISSING')
  }
  return { provider, model, apiKey }
}

/** `meter` comes with a connection that is paid for by Cxma. */
function openConversation(provider, { meter, ...opts }) {
  const { open } = PROVIDERS[provider]
  return meter ? meter(open, opts) : open(opts)
}

/** One plain question and answer, no tools. */
async function completeText({ provider, ...opts }) {
  const { text, stop } = await openConversation(provider, { effort: 'low', ...opts }).next()
  if (stop === 'refusal' && !text) return 'I can\'t help with that request.'
  return text
}

module.exports = {
  PROVIDERS,
  ProviderError,
  parseProvider,
  normalizeProvider,
  resolveModel,
  hasUsableKey,
  projectConnection,
  openConversation,
  completeText,
}
