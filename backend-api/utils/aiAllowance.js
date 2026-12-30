/**
 * The AI included in a plan: a paid Premium project can use Cxma's own Claude
 * key, up to a monthly amount, instead of bringing a key.
 *
 * A project admin chooses it (`ai.useIncluded`), because the project's data
 * then goes to Anthropic through Cxma's account. When the month's amount is
 * used up the AI stops; it never moves on to the project's own key by itself.
 *
 * Every call is counted after it ends and refused beforehand once the project's
 * or Cxma's monthly limit is reached, so the last calls can go slightly over.
 */

const AiUsage = require('../models/aiUsage')
const { getPlan } = require('../middleware/planGuard')
const { ProviderError, projectConnection } = require('./ai')
const { sendAiSpendingAlert } = require('./mailer')

// Everything connectionFor needs to read from a project.
const PROJECT_AI_FIELDS = 'subscriptionTier subscriptionFeatures stripePriceId stripeSubscriptionStatus ' +
  'ai.enabled ai.provider ai.model ai.hasKey ai.keyProvider ai.useIncluded +ai.apiKey.enc +ai.apiKey.iv +ai.apiKey.tag'

const DEFAULT_MODEL = 'claude-opus-5-6'
// US dollars per million tokens, which is millionths of a dollar per token.
// https://platform.claude.com/docs/en/about-claude/pricing
const OPUS_5 = { input: 5, written: 6.25, cached: 0.5, output: 25 }
const PRICES = {
  'claude-fable-5-2': { input: 8, written: 10, cached: 0.2, output: 40 },
  'claude-opus-5-6': { input: 4, written: 5, cached: 0.2, output: 20 },
  'claude-opus-5-5': { input: 4, written: 5, cached: 0.2, output: 20 },
  'claude-opus-5': OPUS_5,
  'claude-opus-4-8': OPUS_5,
  'claude-sonnet-5-6': { input: 2, written: 2.5, cached: 0.1, output: 10 },
  'claude-sonnet-5-5': { input: 2, written: 2.5, cached: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, written: 2.5, cached: 0.2, output: 10 },
}
// A model Anthropic fell back to that isn't listed: count it at the most it could cost.
const HIGHEST = { input: 10, written: 12.5, cached: 1, output: 50 }

const ALERT_AT = [50, 80, 100] // percent of Cxma's monthly limit
// A stopped call keeps running until it can be counted; this keeps someone from
// starting and stopping many before any of them is.
const MAX_CALLS_AT_ONCE = 3
const running = new Map() // project id → calls in progress on this server

// A limit that can't be read allows nothing.
function dollars(name, fallback) {
  const raw = String(process.env[name] || '').trim()
  const n = raw ? Number(raw) : fallback
  return n > 0 && Number.isFinite(n) ? n * 1e6 : 0
}

function config() {
  const model = String(process.env.INCLUDED_AI_MODEL || '').trim()
  return {
    apiKey: String(process.env.INCLUDED_AI_KEY || '').trim(),
    model: PRICES[model] ? model : DEFAULT_MODEL,
    projectLimit: dollars('INCLUDED_AI_PROJECT_LIMIT', 10),
    totalLimit: dollars('INCLUDED_AI_TOTAL_LIMIT', 100),
  }
}

const monthOf = (date) => date.toISOString().slice(0, 7)
const usageId = (who) => `${monthOf(new Date())}:${who}`
function resetsAt() {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
}

/** Whether the project can choose the included AI: 'yes', 'trial' (once it is paid for) or 'no'. */
function includedAi(project) {
  if (!project || !config().apiKey || !getPlan(project).includedAi) return 'no'
  const status = String(project.stripeSubscriptionStatus || '').toLowerCase()
  return status === 'active' ? 'yes' : status === 'trialing' ? 'trial' : 'no'
}

function usesIncluded(project) {
  return Boolean(project && project.ai && project.ai.useIncluded) && includedAi(project) === 'yes'
}

async function spent(who) {
  const doc = await AiUsage.findById(usageId(who)).select('cost').lean()
  return doc ? doc.cost : 0
}

/** Why the included AI can't be used right now, or null. */
async function blocked(projectId) {
  const { projectLimit, totalLimit } = config()
  const [project, total] = await Promise.all([spent(projectId), spent('all')])
  const date = resetsAt().toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
  if (project >= projectLimit) {
    return new ProviderError(`This project has used its included AI for the month. It starts again on ${date}. To keep going now, a project admin can switch to your own AI key in Project Settings → AI.`, 403, 'AI_ALLOWANCE_USED')
  }
  if (total >= totalLimit) {
    return new ProviderError(`Included AI is paused until ${date}. To keep going now, a project admin can switch to your own AI key in Project Settings → AI.`, 403, 'AI_ALLOWANCE_PAUSED')
  }
  return null
}

function costOf(attempts) {
  const cost = attempts.reduce((sum, a) => {
    const price = PRICES[a.model] || HIGHEST
    return sum + a.input * price.input + a.written * price.written + a.cached * price.cached + a.output * price.output
  }, 0)
  return Math.ceil(cost)
}

async function add(who, cost) {
  const save = () => AiUsage.findOneAndUpdate(
    { _id: usageId(who) },
    { $inc: { cost, calls: 1 }, $set: { updatedAt: new Date() } },
    { upsert: true, new: true },
  ).lean()
  try {
    return await save()
  } catch (e) {
    if (e && e.code === 11000) return save() // two first calls of the month at once
    throw e
  }
}

async function record(projectId, usage) {
  const cost = costOf(usage.attempts)
  const [, total] = await Promise.all([add(projectId, cost), add('all', cost)])
  // Each threshold is crossed by exactly one call.
  const { totalLimit } = config()
  const percent = (n) => (n / totalLimit) * 100
  const crossed = ALERT_AT.filter((p) => percent(total.cost - cost) < p && percent(total.cost) >= p).pop()
  if (!crossed) return
  const text = { percent: crossed, spent: total.cost / 1e6, limit: totalLimit / 1e6, month: monthOf(new Date()) }
  console.warn('[ai] included AI spending', JSON.stringify(text))
  const to = String(process.env.INCLUDED_AI_ALERT_EMAIL || '').trim()
  if (to) sendAiSpendingAlert({ to, ...text }).catch((e) => console.error('[ai] spending alert not sent', e && e.message))
}

function whenAborted(signal) {
  return new Promise((_resolve, reject) => {
    if (!signal) return
    const stop = () => reject(new ProviderError('Stopped.', 499, 'ABORTED'))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

/** Opens conversations whose every call is checked first and counted after. */
function meterFor(projectId) {
  return (open, { signal, onToolStart, ...opts }) => {
    // Cutting a call off would leave its cost unknown. So the provider isn't
    // told about a stop: the caller moves on and the call is counted when it ends.
    const chat = open({ ...opts, onToolStart: onToolStart && ((name) => { if (!signal || !signal.aborted) onToolStart(name) }) })
    return {
      ...chat,
      async next() {
        const inProgress = running.get(projectId) || 0
        if (inProgress >= MAX_CALLS_AT_ONCE) throw new ProviderError('The AI is still finishing earlier requests in this project. Try again in a minute.', 429, 'AI_BUSY')
        running.set(projectId, inProgress + 1)
        const call = (async () => {
          try {
            const problem = await blocked(projectId)
            if (problem) throw problem
            const reply = await chat.next()
            await record(projectId, reply.usage).catch((e) => {
              // Don't keep spending what can't be counted.
              console.error('[ai] included AI usage not saved', projectId, e && e.message)
              throw new ProviderError('Something went wrong on our side. Try again in a moment.', 503, 'AI_USAGE_NOT_SAVED')
            })
            return reply
          } finally {
            const left = running.get(projectId) - 1
            if (left) running.set(projectId, left)
            else running.delete(projectId)
          }
        })()
        return Promise.race([call, whenAborted(signal)])
      },
    }
  }
}

/**
 * Provider, model and key for a project read with PROJECT_AI_FIELDS.
 * Throws ProviderError when there is no usable key or the month's amount is used up.
 */
async function connectionFor(project) {
  if (!usesIncluded(project)) return projectConnection(project.ai)
  const projectId = String(project._id)
  const problem = await blocked(projectId)
  if (problem) throw problem
  const { apiKey, model } = config()
  return { provider: 'claude', model, apiKey, meter: meterFor(projectId) }
}

/** What the project's people may know about it: a percentage, not Cxma's costs. */
async function includedAiForClient(project) {
  const available = includedAi(project)
  if (available !== 'yes') return { available, on: false }
  const { projectLimit } = config()
  const cost = await spent(String(project._id))
  return {
    available,
    on: usesIncluded(project),
    usedPercent: projectLimit ? Math.min(100, Math.floor((cost / projectLimit) * 100)) : 100,
    resetsAt: resetsAt(),
  }
}

module.exports = { PROJECT_AI_FIELDS, connectionFor, usesIncluded, includedAi, includedAiForClient, blocked, config, costOf }
