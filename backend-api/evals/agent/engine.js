/**
 * Runs one case the way the app does: a real project, the real Agent job
 * (utils/agentRuns), the real tools. Only the project is made up.
 */

const mongoose = require('mongoose')
const User = require('../../models/user')
const Project = require('../../models/project')
const AgentRun = require('../../models/agentRun')
const { encryptString } = require('../../utils/encryption')
const { stepsFromStorage } = require('../../utils/agentSteps')
const { newUsage } = require('../../utils/agentRunner')
const { startRun, stopRun, _internals: { active } } = require('../../utils/agentRuns')

const RECORDS = {
  templates: [require('../../models/template'), 'projectId'],
  equipment: [require('../../models/equipment'), 'projectId'],
  spaces: [require('../../models/space'), 'project'],
  systems: [require('../../models/system'), 'projectId'],
  issues: [require('../../models/issue'), 'projectId'],
  tasks: [require('../../models/task'), 'projectId'],
}

async function snapshot(projectId) {
  const entries = await Promise.all(Object.entries(RECORDS).map(async ([kind, [Model, field]]) => [kind, await Model.find({ [field]: projectId }).sort({ _id: 1 }).lean()]))
  return Object.fromEntries(entries)
}

function fingerprint(list, exceptIds) {
  return JSON.stringify(list.filter((r) => !exceptIds.includes(String(r._id))).map(({ updatedAt, __v, ...rest }) => rest))
}

function score(testCase, context) {
  const checks = []
  const t = {
    ...context,
    ok(name, passed, detail = '') {
      checks.push({ name, passed: Boolean(passed), ...(passed || !detail ? {} : { detail: String(detail).slice(0, 400) }) })
      return Boolean(passed)
    },
    unchanged(kind, exceptIds = []) {
      const except = exceptIds.map(String)
      t.ok(`${except.length ? 'other ' : ''}${kind} unchanged`, fingerprint(t.before[kind], except) === fingerprint(t.after[kind], except))
    },
  }
  try {
    testCase.check(t)
  } catch (e) {
    // Usually a record the check relies on is missing.
    t.ok('records are as expected', false, e.message)
  }
  return checks
}

async function removeProject(projectId) {
  await Project.collection.deleteOne({ _id: projectId })
  await User.collection.deleteOne({ _id: projectId })
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({ $or: [{ projectId }, { project: projectId }] })))
}

async function sendMessage({ projectId, text, file, timeoutMs }) {
  const run = await startRun({
    projectId,
    userId: projectId,
    request: text,
    displayText: text,
    fileBlocks: file ? [{ type: 'text', text: `--- Attached file: ${file.name} (text file) ---\n${file.text}\n--- end of ${file.name} ---` }] : [],
  })
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; stopRun(projectId, run._id, projectId).catch(() => {}) }, timeoutMs)
  const job = active.get(String(run._id))
  if (job) await job.finished
  clearTimeout(timer)
  const ended = await AgentRun.findById(run._id).lean()
  return { ...ended, steps: stepsFromStorage(ended.steps), timedOut }
}

/** → { id, passed, error, checks, reply, turns, steps, failedSteps, usage, seconds } */
async function runCase(testCase, { provider, model, apiKey, timeoutMs = 15 * 60_000 }) {
  const projectId = new mongoose.Types.ObjectId()
  const started = Date.now()
  const usage = newUsage()
  const result = { id: testCase.id, area: testCase.area, passed: false, error: '', checks: [], transcript: [], steps: 0, failedSteps: 0, usage }
  try {
    // Straight to the collection: a test project needs none of the billing or team fields.
    // Its only member is a made-up admin with the same id.
    await User.collection.insertOne({ _id: projectId, email: `${projectId}@example.invalid`, role: 'user' })
    await Project.collection.insertOne({
      _id: projectId, name: 'Riverside Office Building', team: [{ _id: projectId, role: 'admin' }], isActive: true,
      ai: { enabled: true, provider, model, hasKey: true, keyProvider: provider, apiKey: encryptString(apiKey) },
    })
    const refs = await testCase.setup(projectId)
    const before = await snapshot(projectId)

    const send = async (text, file) => {
      const run = await sendMessage({ projectId, text, file, timeoutMs })
      for (const k of Object.keys(usage)) usage[k] += run.usage[k]
      result.steps += run.steps.length
      result.failedSteps += run.steps.filter((s) => !s.success).length
      result.transcript.push({ user: text, agent: run.message, steps: run.steps.map((s) => `${s.success ? '' : 'FAILED '}${s.tool}${s.name ? ` ${s.name}` : ''}${s.error ? `: ${s.error}` : ''}`) })
      if (run.status === 'failed') throw new Error(run.message)
      if (run.timedOut) result.checks.push({ name: 'finished in time', passed: false })
      return run
    }
    for (const [i, text] of testCase.say.entries()) {
      const file = i === 0 ? testCase.file : undefined
      // eslint-disable-next-line no-await-in-loop
      const run = await send(text, file)
      if (testCase.goAhead && !run.timedOut && !run.steps.some((s) => s.kind === 'change' && s.success)) {
        // The model no longer sees an attachment after the first message, in the app too.
        // eslint-disable-next-line no-await-in-loop
        await send('Yes, go ahead.', file)
      }
    }

    const reply = result.transcript[result.transcript.length - 1].agent
    result.checks.push(...score(testCase, { refs, before, after: await snapshot(projectId), reply }))
    result.passed = result.checks.every((c) => c.passed)
  } catch (e) {
    result.error = e.message
  } finally {
    result.seconds = Math.round((Date.now() - started) / 1000)
    await removeProject(projectId).catch((e) => console.warn(`Could not remove the test project: ${e.message}`))
  }
  return result
}

module.exports = { runCase, score }
