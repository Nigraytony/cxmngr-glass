const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// The provider is a scripted Gemini: each test queues the model's turns.
// Tools run for real against the test database.
describe('Background Agent runs', function () {
  this.timeout(30000)
  const realFetch = global.fetch
  const oldEncKey = process.env.AI_ENCRYPTION_KEY
  let app, Project, Space, AgentRun, Message, runs, token, outsider, projectId, turns, sent

  const turn = (...parts) => ({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }] })
  const say = (text) => turn({ text })
  const callTool = (name, args) => ({ functionCall: { id: `${name}-${Math.random()}`, name, args } })
  const space = (title) => callTool('create_space', { name: title, type: 'Room' })
  const plan = (...steps) => callTool('update_plan', { steps: steps.map(([title, status]) => ({ title, status })) })
  // A model turn that hangs until released (or until the request is aborted).
  function held(body) {
    const h = {}
    h.reached = new Promise((r) => { h.arrive = r })
    h.gate = new Promise((r) => { h.release = r })
    h.body = body
    return h
  }

  const call = (method, path, body, t = token) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${t}`).send(body)
  const send = (message) => call('post', '/api/agent/chat', { projectId, message })
  const poll = (id) => call('get', `/api/agent/runs/${id}?projectId=${projectId}`)
  const history = async () => (await call('get', `/api/agent/history?projectId=${projectId}`)).body
  async function until(check, what) {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      const v = await check()
      if (v) return v
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  const ended = (id) => until(async () => {
    const { body } = await poll(id)
    return body.run.status !== 'running' && body.run
  }, 'the run to end')

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    process.env.AI_ENCRYPTION_KEY = 'a'.repeat(64)
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    Space = require('../models/space')
    AgentRun = require('../models/agentRun')
    Message = require('../models/assistantChatMessage')
    runs = require('../utils/agentRuns')
    await until(() => mongoose.connection.readyState === 1, 'MongoDB')
    await clearDb()
    const register = (email) => withCsrf(request(app).post('/api/users/register')).send({ email, password: 'password123', firstName: 'O', lastName: 'U', company: 'T' })
    const user = await register('owner@example.com')
    token = user.body.accessToken
    outsider = (await register('outsider@example.com')).body.accessToken
    projectId = (await call('post', '/api/projects', { userId: user.body.user._id, name: 'Runs', client: 'C' })).body._id
    await Project.findByIdAndUpdate(projectId, { $set: { isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { ai: true } } })
    const r = await call('put', `/api/projects/${projectId}/ai`, { enabled: true, provider: 'gemini', apiKey: 'g-key' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.body))
  })
  beforeEach(async () => {
    await Promise.all([AgentRun.deleteMany({}), Message.deleteMany({}), Space.deleteMany({})])
    turns = []
    sent = []
    global.fetch = async (_url, o) => {
      sent.push(JSON.parse(o.body))
      let next = turns.shift()
      if (!next) throw new Error('unexpected extra model turn')
      if (next.gate) {
        next.arrive()
        await Promise.race([next.gate, new Promise((_r, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))])
        next = next.body
      }
      const { status = 200, ...body } = next
      return new Response(JSON.stringify(body), { status })
    }
  })
  afterEach(async () => {
    await Promise.all([...runs._internals.active.values()].map((r) => { r.halt('lost'); return r.finished }))
    runs._internals.reset()
    global.fetch = realFetch
  })
  after(async () => {
    if (oldEncKey === undefined) delete process.env.AI_ENCRYPTION_KEY
    else process.env.AI_ENCRYPTION_KEY = oldEncKey
    await clearDb()
    await mongoose.disconnect()
  })

  it('answers at once, shows progress, and saves the reply with nobody watching', async () => {
    const wait = held(turn({ text: 'Both rooms are in.' }))
    turns = [turn(plan(['Create rooms', 'in_progress'], ['Report', 'pending']), space('101'), space('102')), turn(plan(['Create rooms', 'done'], ['Report', 'done'])), wait]
    const start = await send('Add rooms 101 and 102')
    assert.strictEqual(start.status, 202)
    assert.strictEqual(start.body.run.status, 'running')
    const { id } = start.body.run
    await wait.reached

    // What a page opened halfway sees
    const mid = await until(async () => { const h = await history(); return h.run && h.run.steps.length === 2 && h.run.plan[0].status === 'done' && h }, 'progress')
    assert.deepStrictEqual(mid.messages.map((m) => m.role), ['user'])
    assert.strictEqual((await poll(`${id}`)).body.run.id, id)
    const { rev } = await AgentRun.findById(id).lean()
    assert.deepStrictEqual((await call('get', `/api/agent/runs/${id}?projectId=${projectId}&rev=${rev}`)).body, { unchanged: true })

    wait.release()
    await until(async () => !(await AgentRun.exists({ status: 'running' })), 'the end')
    const done = await history()
    assert.strictEqual(done.run, null)
    assert.strictEqual(done.messages[1].content, 'Both rooms are in.')
    assert.strictEqual(done.messages[1].toolResults.length, 2, 'the checklist is not a step')
    assert.strictEqual(await Space.countDocuments({ project: projectId }), 2)
  })

  it('runs one job per project, and only for its members', async () => {
    const wait = held(say('ok'))
    turns = [wait]
    const first = await send('one')
    const second = await send('two')
    assert.strictEqual(second.status, 409)
    assert.strictEqual(second.body.code, 'AGENT_BUSY')
    assert.strictEqual(await Message.countDocuments({}), 1)
    const { id } = first.body.run
    assert.strictEqual((await call('get', `/api/agent/runs/${id}?projectId=${projectId}`, undefined, outsider)).status, 403)
    assert.strictEqual((await call('post', `/api/agent/runs/${id}/stop`, { projectId }, outsider)).status, 403)
    wait.release()
    await ended(id)
    turns = [say('again')]
    assert.strictEqual((await send('three')).status, 202)
  })

  it('stops on request, keeps finished work and starts nothing new', async () => {
    const wait = held(turn(space('103')))
    turns = [turn(space('101')), wait]
    const { id } = (await send('Add rooms')).body.run
    await wait.reached
    assert.strictEqual((await call('post', `/api/agent/runs/${id}/stop`, { projectId })).status, 200)
    const run = await ended(id)
    assert.strictEqual(run.status, 'stopped')
    assert.match(run.message, /Stopped after 1 change\./)
    assert.strictEqual(await Space.countDocuments({}), 1)
    assert.strictEqual((await history()).messages[1].toolResults.length, 1)
  })

  it('keeps what was done when the provider fails halfway, so "continue" works', async () => {
    turns = [turn(plan(['Add 101', 'done'], ['Add 102', 'pending']), space('101')), { status: 402, error: { message: 'no credit' } }]
    const run = await ended((await send('Add rooms')).body.run.id)
    assert.strictEqual(run.status, 'failed')
    assert.match(run.message, /after 1 change: .*out of credit/)
    turns = [say('Resuming?')]
    await ended((await send('continue')).body.run.id)
    const replayed = JSON.stringify(sent[sent.length - 1].contents)
    assert.match(replayed, /101.*✓/)
    assert.match(replayed, /\[not done\] Add 102/)
  })

  it('hands a job over on shutdown, and the next server finishes it once', async () => {
    const wait = held(turn(space('999')))
    turns = [turn(plan(['Add 101', 'done'], ['Add 102', 'pending']), space('101')), wait]
    const { id } = (await send('Add rooms 101 and 102')).body.run
    await wait.reached
    await runs.shutdown()
    const paused = await AgentRun.findById(id).lean()
    assert.strictEqual(paused.status, 'running')
    assert.strictEqual(paused.steps.length, 1)
    assert.strictEqual(await Message.countDocuments({ role: 'assistant' }), 0)
    assert.strictEqual((await send('another')).status, 503)

    runs._internals.reset() // the new server
    turns = [turn(space('102'), plan(['Add 101', 'done'], ['Add 102', 'done'])), say('Done, both rooms.')]
    await Promise.all([runs._internals.sweep(), runs._internals.sweep()])
    const run = await ended(id)
    assert.strictEqual(run.message, 'Done, both rooms.')
    assert.strictEqual(run.steps.length, 2)
    const resumed = JSON.stringify(sent[2].contents)
    assert.match(resumed, /server restarted/)
    assert.match(resumed, /101.*✓/)
    assert.strictEqual(await Message.countDocuments({ role: 'assistant' }), 1)
    assert.strictEqual(await Space.countDocuments({}), 2)
  })

  const abandoned = (extra) => AgentRun.create({
    projectId, slot: projectId, worker: 'dead', leaseUntil: new Date(Date.now() - 1000), request: 'Read this', statusText: 'Working…',
    userMessageId: new mongoose.Types.ObjectId(), replyId: new mongoose.Types.ObjectId(), ...extra,
  })

  it('explains itself when a crashed job cannot be continued', async () => {
    const files = await abandoned({ hasFiles: true })
    await runs._internals.sweep()
    const a = await ended(String(files._id))
    assert.strictEqual(a.status, 'failed')
    assert.match(a.message, /Attach them again/)

    const looping = await abandoned({ attempts: 5 })
    await runs._internals.sweep()
    assert.match((await ended(String(looping._id))).message, /kept being interrupted/)
    assert.strictEqual(sent.length, 0)
  })

  it('honours a stop requested while no server had the job', async () => {
    const r = await abandoned({ stopRequested: true })
    await runs._internals.sweep()
    assert.strictEqual((await ended(String(r._id))).status, 'stopped')
    assert.strictEqual(sent.length, 0)
  })

  it('writes no reply once another server owns the job', async () => {
    const wait = held(say('from the old server'))
    turns = [wait]
    const { id } = (await send('hello')).body.run
    await wait.reached
    await AgentRun.updateOne({ _id: id }, { $set: { worker: 'other' } })
    const { finished } = runs._internals.active.get(id)
    wait.release()
    await finished
    assert.strictEqual((await AgentRun.findById(id).lean()).status, 'running')
    assert.strictEqual(await Message.countDocuments({ role: 'assistant' }), 0)
  })

  it('is asked once to finish open checklist items, but may stop to ask a question', async () => {
    turns = [turn(plan(['Add 101', 'pending'])), say('All set!'), turn(space('101'), plan(['Add 101', 'done'])), say('Room 101 is in.')]
    const run = await ended((await send('Add room 101')).body.run.id)
    assert.strictEqual(run.message, 'Room 101 is in.')
    assert.match(JSON.stringify(sent[2].contents), /open items: Add 101/)

    turns = [turn(plan(['Add 102', 'pending'])), say('Which floor?')]
    assert.strictEqual((await ended((await send('Add room 102')).body.run.id)).message, 'Which floor?')
  })
})
