/**
 * Background Agent jobs.
 *
 * A job is an AgentRun document. The server working on it holds a short lease
 * and keeps renewing it; progress is saved as it happens, so the chat can be
 * closed and reopened, on any device.
 *
 * If that server goes away (deploy, crash), the lease lapses and another one
 * continues the job: a fresh conversation that is told what was already done.
 * All writes are conditional on still owning the run, so two servers never
 * both finish it.
 */

const crypto = require('crypto')
const os = require('os')
const mongoose = require('mongoose')
const AgentRun = require('../models/agentRun')
const AssistantChatMessage = require('../models/assistantChatMessage')
const Project = require('../models/project')
const { isTruthy } = require('../middleware/validate')
const { runAgent, newUsage } = require('./agentRunner')
const { planAsText } = require('./agentPlan')
const { claimOldReplies, latestMessages, pruneMessages } = require('./agentChats')
const { saveFiles, loadFiles, loadLatestFiles, forgetFiles } = require('./agentFiles')
const { loadAccess } = require('./agentPermissions')
const { STATIC_PROMPT, buildProjectSnapshot } = require('./agentPrompt')
const { stepsForStorage, stepsFromStorage } = require('./agentSteps')
const { getToolLabel } = require('./agentTools')
const { projectConnection } = require('./ai')

const LEASE_MS = 60_000
const HEARTBEAT_MS = 5_000
const SWEEP_MS = 15_000
const SHUTDOWN_WAIT_MS = 20_000
const MAX_ATTEMPTS = 5
const MAX_HISTORY_MESSAGES = 30 // prior messages replayed as context
const FILE_MESSAGES = 10 // attached files stay in the context for this many messages
const AI_FIELDS = 'ai.enabled ai.provider ai.model ai.hasKey ai.keyProvider +ai.apiKey.enc +ai.apiKey.iv +ai.apiKey.tag'

const WORKER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`

// Runs this process is working on: id → { halt, finished }
const active = new Map()
let sweepTimer = null
let shuttingDown = false

class RunError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v))
}

function lease() {
  return new Date(Date.now() + LEASE_MS)
}

// ---------------------------------------------------------------------------
// What the model reads
// ---------------------------------------------------------------------------

function stepsAsText(steps) {
  return steps.map((t) => {
    const label = getToolLabel(t.tool) || asString(t.tool)
    const nm = t.name ? ` "${t.name}"` : ''
    const id = t.id ? ` (id ${t.id})` : ''
    return t.success ? `${label}${nm}${id} ✓` : `${label}${nm} ✗ failed${t.error ? `: ${asString(t.error).slice(0, 120)}` : ''}`
  }).join('; ')
}

// Replay an assistant turn with the ledger of what its tools ACTUALLY did,
// including record ids. History stores text only; without the ledger the
// model on the next turn can't find the records it just made ("now add tests
// to that AHU") and may imitate past prose without calling tools.
function groundAssistantContent(doc) {
  const text = asString(doc && doc.content)
  if (!doc || doc.role !== 'assistant' || !Array.isArray(doc.toolResults)) return text
  const plan = doc.plan && doc.plan.length ? ` Checklist: ${planAsText(doc.plan)}.` : ''
  if (!doc.toolResults.length) return `${text}\n\n[history note: no tools ran in this turn — nothing was created, changed or deleted.${plan}]`
  return `${text}\n\n[history note: tools run in this turn: ${stepsAsText(doc.toolResults.slice(0, 60))}.${plan}]`
}

function resumeNote(run) {
  const steps = run.steps || []
  return [
    '[system note: the server restarted while you were working on this request, so you are continuing it now.',
    steps.length ? `Steps already run: ${stepsAsText(steps)}.` : 'No steps were recorded.',
    run.plan && run.plan.length ? `Your checklist: ${planAsText(run.plan)}.` : '',
    'Do only what is left. The last step may have run without being recorded, so check for a record before creating it again.]',
  ].filter(Boolean).join(' ')
}

async function buildMessages(run, fileBlocks) {
  // Only this person's conversation: the model repeats what it reads.
  const history = await latestMessages({
    projectId: run.projectId,
    userId: run.userId,
    limit: MAX_HISTORY_MESSAGES,
    extra: { createdAt: { $lte: run.createdAt }, _id: { $ne: run.userMessageId } },
  })
  // Newly attached files replace earlier ones, so requests don't keep growing.
  const earlier = fileBlocks.length ? null : await loadLatestFiles({
    projectId: run.projectId,
    userId: run.userId,
    messageIds: history.slice(0, FILE_MESSAGES).filter((m) => m.role === 'user').map((m) => m._id),
  }).catch((e) => {
    console.warn('[agent] could not read earlier files', e && e.message)
    return null
  })
  history.reverse()
  // History must start with a user message for every provider.
  const replay = history.map((m) => {
    if (m.role === 'assistant') return { role: 'assistant', content: groundAssistantContent(m) }
    const text = asString(m.content)
    return { role: 'user', content: earlier && earlier.messageId === String(m._id) ? [...earlier.blocks, { type: 'text', text }] : text }
  })
  while (replay.length && replay[0].role !== 'user') replay.shift()
  const text = run.attempts > 1 ? `${run.request}\n\n${resumeNote(run)}` : run.request
  return [...replay, { role: 'user', content: fileBlocks.length ? [...fileBlocks, { type: 'text', text }] : text }]
}

// ---------------------------------------------------------------------------
// Running a job
// ---------------------------------------------------------------------------

function mine(run) {
  return { _id: run._id, worker: WORKER, status: 'running' }
}

/** Save the reply to the chat history, then close the run. Safe to repeat. */
async function finish(run, state, { status, message }) {
  if (!await AgentRun.exists(mine(run))) return
  const steps = stepsForStorage(state.steps)
  const plan = state.plan
  await AssistantChatMessage.updateOne({ _id: run.replyId }, {
    $setOnInsert: { projectId: run.projectId, userId: run.userId, role: 'assistant', content: message, toolResults: steps, plan, createdAt: new Date() },
  }, { upsert: true })
  await AgentRun.updateOne(mine(run), {
    $set: { status, message, steps, plan, usage: state.usage, statusText: '', slot: String(run._id) },
    $inc: { rev: 1 },
  })
  await pruneMessages(run).catch((e) => console.warn('[agent] prune failed', e && e.message))
}

/** Give the job up so another server continues it straight away. */
function release(run, state) {
  return AgentRun.updateOne(mine(run), {
    $set: { worker: '', leaseUntil: new Date(0), steps: stepsForStorage(state.steps), plan: state.plan, usage: state.usage, statusText: 'Paused while the server restarts…' },
    $inc: { rev: 1 },
  })
}

// Why a job picked up from another server can't go on, or ''.
function resumeProblem(run, fileBlocks) {
  if (run.attempts > MAX_ATTEMPTS) return 'This job kept being interrupted, so I stopped it.'
  if (run.hasFiles && !fileBlocks.length) return 'The server restarted while I was working, and I no longer have the files you attached. Attach them again and reply "continue" to finish.'
  return ''
}

async function work(run, uploaded, halted, signal, state, save) {
  const saved = await AssistantChatMessage.findById(run.replyId).select('content').lean()
  if (saved) return { status: 'done', message: saved.content }

  const fileBlocks = run.hasFiles && !uploaded.length ? await loadFiles(run.userMessageId) : uploaded
  const problem = resumeProblem(run, fileBlocks)
  if (problem) return { status: 'failed', message: problem }
  if (isTruthy(process.env.DISABLE_AI)) return { status: 'failed', message: 'The Agent is temporarily turned off. Try again later.' }

  const project = await Project.findById(run.projectId).select(`name ${AI_FIELDS}`).lean()
  if (!project || !project.ai || !project.ai.enabled) return { status: 'failed', message: 'AI is disabled for this project.' }
  // The job runs with the rights of the person who asked for it.
  const readAccess = () => loadAccess(run.userId, run.projectId)
  const access = await readAccess()
  if (!access.isMember) return { status: 'failed', message: 'You no longer have access to this project.' }
  const { provider, model, apiKey } = projectConnection(project.ai)
  const [snapshot, messages] = await Promise.all([buildProjectSnapshot(project, access), buildMessages(run, fileBlocks)])

  const result = await runAgent(provider, {
    apiKey,
    model,
    system: [STATIC_PROMPT, snapshot],
    messages,
    projectId: String(run.projectId),
    loadAccess: readAccess,
    ledger: state.steps,
    plan: state.plan,
    usage: state.usage,
    signal,
    isAborted: () => Boolean(halted()),
    emit: (ev) => {
      if (ev.type === 'plan') state.plan = ev.plan
      else if (ev.type === 'status') state.statusText = ev.text
      // 'tool': the runner has already added it to state.steps
      save()
    },
  })
  if (result.stopped === 'error') console.warn('[agent] provider error', provider, model, String(run._id))
  const status = result.stopped === 'aborted' ? 'stopped' : result.stopped === 'error' ? 'failed' : 'done'
  // The model never answered. A file it can't take would fail every later message too.
  if (status === 'failed' && !state.usage.calls) {
    await forgetFiles(run).catch((e) => console.warn('[agent] could not remove the attached files', e && e.message))
  }
  return { status, message: result.message }
}

async function execute(run, fileBlocks) {
  const controller = new AbortController()
  let reason = run.stopRequested ? 'stop' : '' // 'stop' | 'shutdown' | 'lost'
  const halt = (why) => {
    if (reason) return
    reason = why
    controller.abort()
  }
  active.get(String(run._id)).halt = halt

  const state = {
    steps: stepsFromStorage(run.steps),
    usage: { ...newUsage(), ...run.usage },
    plan: (run.plan || []).map((s) => ({ title: s.title, status: s.status })),
    statusText: run.attempts > 1 ? 'Picking up where I left off…' : 'Thinking…',
  }

  // One write at a time; changes made meanwhile go into the next one.
  let dirty = false
  let saving = null
  const save = () => {
    dirty = true
    if (!saving) {
      saving = (async () => {
        while (dirty) {
          dirty = false
          try {
            // eslint-disable-next-line no-await-in-loop
            await AgentRun.updateOne(mine(run), {
              $set: { steps: stepsForStorage(state.steps), plan: state.plan, usage: state.usage, statusText: state.statusText },
              $inc: { rev: 1 },
            })
          } catch (e) { console.warn('[agent] progress not saved', e && e.message) }
        }
        saving = null
      })()
    }
    return saving
  }

  let leaseEnds = Date.now() + LEASE_MS
  let beating = false
  const heartbeat = setInterval(async () => {
    // Can't reach the database: let go before another server takes over.
    if (Date.now() > leaseEnds - 2 * HEARTBEAT_MS) halt('lost')
    if (beating) return
    beating = true
    const until = lease()
    try {
      const doc = await AgentRun.findOneAndUpdate(mine(run), { $set: { leaseUntil: until } }, { new: true }).select('stopRequested').lean()
      if (!doc) halt('lost')
      else {
        leaseEnds = until.getTime()
        if (doc.stopRequested) halt('stop')
      }
    } catch (e) {
      console.warn('[agent] heartbeat failed', e && e.message)
    } finally {
      beating = false
    }
  }, HEARTBEAT_MS)

  try {
    let outcome
    try {
      outcome = await work(run, fileBlocks, () => reason, controller.signal, state, save)
    } catch (e) {
      const known = e && e.name === 'ProviderError'
      if (!known) console.error('[agent] run failed', String(run._id), e && (e.stack || e.message))
      outcome = { status: 'failed', message: known ? e.message : 'Something went wrong on our side, so I had to stop. Reply "continue" to try again.' }
    }
    if (saving) await saving
    if (reason === 'lost') return
    // A job that was already over when the server began to shut down is finished normally.
    if (reason === 'shutdown' && outcome.status === 'stopped') await release(run, state)
    else await finish(run, state, outcome)
  } catch (e) {
    // The lease lapses and the run is picked up again.
    console.error('[agent] could not save run', String(run._id), e && (e.stack || e.message))
  } finally {
    clearInterval(heartbeat)
  }
}

function launch(run, fileBlocks = []) {
  const id = String(run._id)
  const entry = { halt: () => {}, finished: null }
  active.set(id, entry)
  entry.finished = execute(run, fileBlocks).finally(() => active.delete(id))
  if (shuttingDown) entry.halt('shutdown')
  return entry.finished
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

const BUSY = 'The Agent is already working on your request in this project. Wait for it to finish, or stop it first.'
const BUSY_FOR_OTHERS = 'The Agent is busy with another request in this project. Try again in a few minutes.'

/** The job this person has running in the project, if any. */
function findActiveRun(projectId, userId) {
  return userId ? AgentRun.findOne({ slot: String(projectId), userId }).lean() : null
}

/** Delete a person's conversation in a project. False while a job is running. */
async function deleteChat(projectId, userId) {
  if (await findActiveRun(projectId, userId)) return false
  await claimOldReplies(projectId)
  await Promise.all([
    AssistantChatMessage.deleteMany({ projectId, userId }),
    AgentRun.deleteMany({ projectId, userId, status: { $ne: 'running' } }),
    forgetFiles({ projectId, userId }),
  ])
  return true
}

/** Record the user's message and start working on it. */
async function startRun({ projectId, userId, request, displayText, fileBlocks = [] }) {
  if (shuttingDown) throw new RunError('The server is restarting. Try again in a moment.', 503, 'RESTARTING')
  await AgentRun.init() // the unique index must exist before relying on it
  let run
  try {
    run = await AgentRun.create({
      projectId,
      userId,
      slot: String(projectId),
      worker: WORKER,
      leaseUntil: lease(),
      request,
      hasFiles: fileBlocks.length > 0,
      statusText: 'Thinking…',
      userMessageId: new mongoose.Types.ObjectId(),
      replyId: new mongoose.Types.ObjectId(),
    })
  } catch (e) {
    if (e && e.code === 11000) throw new RunError(await findActiveRun(projectId, userId) ? BUSY : BUSY_FOR_OTHERS, 409, 'AGENT_BUSY')
    throw e
  }
  try {
    await AssistantChatMessage.create({ _id: run.userMessageId, projectId, userId, role: 'user', content: displayText })
  } catch (e) {
    await AgentRun.deleteOne({ _id: run._id })
    throw e
  }
  if (userId && fileBlocks.length) {
    await saveFiles({ projectId, userId, messageId: run.userMessageId, blocks: fileBlocks })
      .catch((e) => console.warn('[agent] could not keep the attached files', e && e.message))
  }
  const doc = run.toObject()
  launch(doc, fileBlocks)
  return doc
}

/** Ask a run to stop. Steps already in progress finish; no new ones start. */
async function stopRun(projectId, runId, userId) {
  const run = await AgentRun.findOneAndUpdate(
    { _id: runId, projectId, userId, status: 'running' },
    { $set: { stopRequested: true }, $inc: { rev: 1 } },
    { new: true },
  ).lean()
  const here = active.get(String(runId))
  if (run && here) here.halt('stop')
  return run || AgentRun.findOne({ _id: runId, projectId, userId }).lean()
}

function runForClient(run) {
  return {
    id: String(run._id),
    status: run.status,
    stopRequested: Boolean(run.stopRequested),
    statusText: run.statusText || '',
    plan: run.plan || [],
    steps: stepsFromStorage(run.steps),
    message: run.message || '',
    replyId: String(run.replyId),
    rev: run.rev,
  }
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

/** Take over runs whose server is gone. Resolves once they have been claimed. */
async function sweep() {
  while (!shuttingDown) {
    // eslint-disable-next-line no-await-in-loop
    const run = await AgentRun.findOneAndUpdate(
      { status: 'running', leaseUntil: { $lt: new Date() } },
      { $set: { worker: WORKER, leaseUntil: lease() }, $inc: { attempts: 1, rev: 1 } },
      { new: true },
    ).lean()
    if (!run) return
    console.info('[agent] continuing run', String(run._id), 'attempt', run.attempts)
    launch(run)
  }
}

function startWorker() {
  if (sweepTimer) return
  const tick = () => sweep().catch((e) => console.warn('[agent] sweep failed', e && e.message))
  sweepTimer = setInterval(tick, SWEEP_MS)
  sweepTimer.unref()
  tick()
}

/** Hand running jobs over. Waits for steps in progress so none is cut in half. */
async function shutdown() {
  shuttingDown = true
  clearInterval(sweepTimer)
  sweepTimer = null
  const running = [...active.values()]
  running.forEach((r) => r.halt('shutdown'))
  let timer
  await Promise.race([
    Promise.all(running.map((r) => r.finished)),
    new Promise((resolve) => { timer = setTimeout(resolve, SHUTDOWN_WAIT_MS) }),
  ])
  clearTimeout(timer)
}

module.exports = {
  RunError,
  startRun,
  stopRun,
  findActiveRun,
  deleteChat,
  runForClient,
  startWorker,
  shutdown,
  _internals: { sweep, active, groundAssistantContent, resumeNote, reset: () => { shuttingDown = false } },
}
