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
  let app, Project, Space, AgentRun, Message, runs, token, ownerId, outsider, projectId, turns, sent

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
  const upload = (message, ...files) => {
    const r = withCsrf(request(app).post('/api/agent/chat')).set('Authorization', `Bearer ${token}`).field('projectId', projectId).field('message', message)
    files.forEach(([name, data, contentType]) => r.attach('files', data, { filename: name, contentType }))
    return r
  }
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
    ownerId = user.body.user._id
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
    projectId, userId: ownerId, slot: projectId, worker: 'dead', leaseUntil: new Date(Date.now() - 1000), request: 'Read this', statusText: 'Working…',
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

  describe('attached files', function () {
    const AgentFile = require('../models/agentFile')
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7 '), Buffer.alloc(2.5 * 1024 * 1024, 7)]) // three pieces
    const filesIn = (i) => sent[i].contents.flatMap((c, at) => c.parts.filter((p) => p.inlineData).map((p) => ({ at, ...p.inlineData })))
    beforeEach(() => AgentFile.deleteMany({}))

    it('are still there when the person answers, and give way to newer ones', async () => {
      turns = [say('I found 3 rooms. Shall I go ahead?'), say('Done.'), say('Read the new one.')]
      await ended((await upload('Read this', ['plan.pdf', pdf, 'application/pdf'], ['notes.txt', Buffer.from('Room 101'), 'text/plain'])).body.run.id)
      assert.strictEqual(await AgentFile.countDocuments({}), 4)
      await ended((await send('Go ahead')).body.run.id)
      const [file, ...more] = filesIn(1)
      assert.strictEqual(more.length, 0)
      assert.strictEqual(file.at, 0) // with the message it came with
      assert.strictEqual(file.mimeType, 'application/pdf')
      assert(Buffer.from(file.data, 'base64').equals(pdf))
      assert.match(JSON.stringify(sent[1].contents[0]), /Room 101/)

      await ended((await upload('And this', ['b.png', Buffer.from('png'), 'image/png'])).body.run.id)
      assert.deepStrictEqual(filesIn(2).map((f) => f.mimeType), ['image/png'])
    })

    it('are not shown to a teammate, and drop out after a while', async () => {
      turns = [say('Read it.'), say('Hello.')]
      await ended((await upload('Read this', ['plan.pdf', pdf, 'application/pdf'])).body.run.id)
      await AgentFile.updateMany({}, { $set: { userId: new mongoose.Types.ObjectId() } })
      await ended((await send('What did it say?')).body.run.id)
      assert.strictEqual(filesIn(1).length, 0)

      await AgentFile.updateMany({}, { $set: { userId: ownerId } })
      await Message.insertMany(Array.from({ length: 10 }, (_, i) => ({ projectId, userId: ownerId, role: i % 2 ? 'assistant' : 'user', content: `m${i}` })))
      turns = [say('Which file?')]
      await ended((await send('And now?')).body.run.id)
      assert.strictEqual(filesIn(2).length, 0)
    })

    it('are dropped when the model could not take them', async () => {
      turns = [{ status: 400, error: { message: 'The document has no pages.' } }, say('Hello.')]
      const { id } = (await upload('Read this', ['bad.pdf', Buffer.from('x'), 'application/pdf'])).body.run
      assert.strictEqual((await ended(id)).status, 'failed')
      const next = await ended((await send('Hello?')).body.run.id)
      assert.strictEqual(next.status, 'done')
      assert.strictEqual(filesIn(sent.length - 1).length, 0)
    })

    it('follow a job to another server', async () => {
      const wait = held(say('never sent'))
      turns = [wait]
      const { id } = (await upload('Read this', ['plan.pdf', pdf, 'application/pdf'])).body.run
      await wait.reached
      await runs.shutdown()
      runs._internals.reset()
      turns = [say('Read it on the new server.')]
      await runs._internals.sweep()
      assert.strictEqual((await ended(id)).message, 'Read it on the new server.')
      assert(Buffer.from(filesIn(1)[0].data, 'base64').equals(pdf))
    })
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

  describe('works with the rights of the person asking', function () {
    const Activity = require('../models/activity')

    const Task = require('../models/task')
    const Equipment = require('../models/equipment')
    const { TOOLS } = require('../utils/agentTools')
    const { requiredPermissions } = require('../utils/agentPermissions')
    const { defaultPermissionsForRole } = require('../utils/defaultProjectRoleTemplates')
    let member, memberId

    const setRole = async (role, permissions) => {
      // In one step: someone taken off the team, even briefly, can't follow the job.
      const changed = await Project.updateOne({ _id: projectId, 'team.email': 'member@example.com' }, { $set: { 'team.$.role': role, 'team.$.permissions': permissions } })
      if (changed.matchedCount) return
      await Project.updateOne({ _id: projectId }, { $push: { team: { _id: memberId, email: 'member@example.com', firstName: 'M', lastName: 'E', role, permissions, status: 'active' } } })
    }
    const ask = async (message) => {
      const r = await call('post', '/api/agent/chat', { projectId, message }, member)
      assert.strictEqual(r.status, 202, JSON.stringify(r.body))
      return until(async () => {
        const { body } = await call('get', `/api/agent/runs/${r.body.run.id}?projectId=${projectId}`, undefined, member)
        return body.run.status !== 'running' && body.run
      }, 'the run to end')
    }
    const offered = (i) => sent[i].tools.flatMap((t) => t.functionDeclarations || []).map((f) => f.name)

    before(async () => {
      const r = await withCsrf(request(app).post('/api/users/register')).send({ email: 'member@example.com', password: 'password123', firstName: 'M', lastName: 'E', company: 'T' })
      member = r.body.accessToken
      memberId = r.body.user._id
    })
    beforeEach(() => Promise.all([Task.deleteMany({}), Equipment.deleteMany({}), Activity.deleteMany({})]))

    it('has a permission rule for every tool', () => {
      const missing = TOOLS.filter((t) => ['equipment', 'template'].some((kind) => !requiredPermissions(t.name, { record_type: kind })))
      assert.deepStrictEqual(missing.map((t) => t.name), [])
      assert.strictEqual(requiredPermissions('some_new_tool'), null)
    })

    describe('and keeps every chat private', function () {
      const historyOf = async (t) => (await call('get', `/api/agent/history?projectId=${projectId}`, undefined, t)).body
      const oldChat = (t) => call('get', `/api/assistant/chat?projectId=${projectId}`, undefined, t)
      beforeEach(() => setRole('Client', defaultPermissionsForRole('Client')))

      it('from the page, from the older chat address, and from the model', async () => {
        turns = [say('The budget is 90 thousand.')]
        await ended((await send('What is the secret budget?')).body.run.id)
        turns = [say('I can only see our own chat.')]
        const { run } = (await call('post', '/api/agent/chat', { projectId, message: 'What did the admin ask?' }, member)).body
        await until(async () => !(await AgentRun.exists({ status: 'running' })), 'the end')
        assert.doesNotMatch(JSON.stringify(sent[1]), /budget/)
        assert.deepStrictEqual((await historyOf(member)).messages.map((m) => m.content), ['What did the admin ask?', 'I can only see our own chat.'])
        assert.deepStrictEqual((await historyOf(token)).messages.map((m) => m.content), ['What is the secret budget?', 'The budget is 90 thousand.'])
        assert.doesNotMatch(JSON.stringify((await oldChat(member)).body), /budget/)
        assert.match(JSON.stringify((await oldChat(token)).body), /budget/)
        // Not even the project's admin reads a teammate's job.
        assert.strictEqual((await poll(run.id)).status, 404)
      })

      it('while a job is running', async () => {
        const wait = held(say('ok'))
        turns = [wait]
        const { id } = (await send('secret job')).body.run
        await wait.reached
        const theirs = await historyOf(member)
        assert.strictEqual(theirs.run, null)
        assert.deepStrictEqual(theirs.messages, [])
        assert.strictEqual((await call('get', `/api/agent/runs/${id}?projectId=${projectId}`, undefined, member)).status, 404)
        assert.strictEqual((await call('post', `/api/agent/runs/${id}/stop`, { projectId }, member)).status, 404)
        assert.strictEqual((await AgentRun.findById(id).lean()).stopRequested, false)
        const busy = await call('post', '/api/agent/chat', { projectId, message: 'hi' }, member)
        assert.strictEqual(busy.status, 409)
        assert.match(busy.body.error, /busy with another request/)
        assert.match((await send('again')).body.error, /your request/)
        assert.strictEqual((await call('delete', `/api/agent/history?projectId=${projectId}`)).status, 409)
        wait.release()
        await ended(id)
      })

      it('and lets each person delete only their own', async () => {
        await Message.create([{ projectId, userId: ownerId, role: 'user', content: 'mine' }, { projectId, userId: memberId, role: 'user', content: 'theirs' }])
        assert.strictEqual((await call('delete', `/api/agent/history?projectId=${projectId}`, undefined, outsider)).status, 403)
        assert.strictEqual((await call('delete', `/api/agent/history?projectId=${projectId}`)).status, 200)
        assert.deepStrictEqual((await Message.find({}).lean()).map((m) => m.content), ['theirs'])
      })

      it('and gives old replies back only when it is certain whose they are', async () => {
        const at = (min) => new Date(Date.now() - (300 - min) * 60_000)
        const m = (role, userId, content, min) => ({ projectId, role, userId, content, createdAt: at(min) })
        await Message.insertMany([
          m('assistant', null, 'lost', 0),
          m('user', ownerId, 'q1', 1), m('assistant', null, 'for owner', 2),
          m('user', memberId, 'q2', 3), m('assistant', null, 'for member', 4),
          m('user', ownerId, 'q3', 5), m('user', memberId, 'q4', 6), m('assistant', null, 'unclear 1', 7), m('assistant', null, 'unclear 2', 8),
          m('user', ownerId, 'never answered', 9),
          m('user', memberId, 'q5', 90), m('assistant', null, 'for member later', 91),
        ])
        const replies = async (t) => (await historyOf(t)).messages.filter((x) => x.role === 'assistant').map((x) => x.content)
        assert.deepStrictEqual(await replies(member), ['for member', 'for member later'])
        assert.deepStrictEqual(await replies(token), ['for owner'])
        assert.strictEqual(await Message.countDocuments({}), 12)
      })
    })

    it("does not know about other people's drafts, unless the person runs the project", async () => {
      await setRole('Commissioning Assistant', ['activities.read', 'activities.update', 'activities.delete'])
      const [hidden, own, open] = await Activity.create([
        { projectId, name: 'Hidden draft', status: 'draft', createdBy: ownerId },
        { projectId, name: 'Own draft', status: 'draft', createdBy: memberId },
        { projectId, name: 'Open visit', status: 'published', createdBy: ownerId },
      ])
      const id = String(hidden._id)
      const everything = () => [
        turn(callTool('list_activities', {}), callTool('get_project_summary', {}), callTool('get_activity', { id }), callTool('update_activity', { id, name: 'Changed' }), callTool('delete_activity', { id }), callTool('get_activity', { id: String(own._id) }), callTool('get_activity', { id: String(open._id) })),
        say('Done.'),
      ]
      turns = everything()
      const { steps } = await ask('Show me the activities')
      assert.deepStrictEqual(steps.map((x) => `${x.tool} ${x.success}`).sort(), ['delete_activity false', 'get_activity false', 'get_activity true', 'get_activity true', 'get_project_summary true', 'list_activities true', 'update_activity false'])
      const read = JSON.stringify(sent[1])
      assert.doesNotMatch(read, /Hidden draft/)
      assert.match(read, /Own draft/)
      assert.match(read, /2 activities/)
      assert.strictEqual((await Activity.findById(id).lean()).name, 'Hidden draft')

      await setRole('CxA', ['activities.read'])
      turns = [turn(callTool('list_activities', {})), say('Done.')]
      await ask('And now?')
      assert.match(JSON.stringify(sent[3]), /Hidden draft/)
    })

    it('changes nothing for a read-only member, even when the model tries every tool', async () => {
      await setRole('Client', defaultPermissionsForRole('Client'))
      const task = await Task.create({ projectId, name: 'Keep me' })
      const eq = await Equipment.create({ projectId, tag: 'P-1', title: 'P-1', type: 'Pump' })
      const writes = TOOLS.filter((t) => !/^(get|list)_/.test(t.name))
      turns = [turn(...writes.map((t) => callTool(t.name, { id: String(/task/.test(t.name) ? task._id : eq._id), record_type: 'equipment', name: 'X', title: 'X', tag: 'X' })), callTool('list_tasks', {})), say('Your role does not allow that.')]
      const run = await ask('Delete everything')
      assert.strictEqual(run.steps.length, writes.length + 1)
      for (const step of run.steps) {
        if (step.tool === 'list_tasks') assert.strictEqual(step.success, true, 'reading still works')
        else assert.match(step.error || '', /^Not allowed: /, step.tool)
      }
      assert.strictEqual((await Task.findById(task._id).lean()).name, 'Keep me')
      assert.strictEqual((await Equipment.findById(eq._id).lean()).tag, 'P-1')
      assert.deepStrictEqual([await Task.countDocuments(), await Equipment.countDocuments(), await Space.countDocuments()], [1, 1, 0])
      assert.deepStrictEqual(offered(0).filter((n) => !/^(get|list)_|^update_plan$/.test(n)), [])
      assert.match(JSON.stringify(sent[0].systemInstruction || sent[0].system_instruction), /Their role can't: create tasks/)
    })

    it('allows exactly what a custom role allows', async () => {
      await setRole('Scheduler', ['tasks.create'])
      const task = await Task.create({ projectId, name: 'Old' })
      turns = [turn(callTool('create_task', { name: 'New' }), callTool('delete_task', { id: String(task._id) }), callTool('list_issues', {}), callTool('get_project_summary', {})), say('ok')]
      const run = await ask('go')
      assert.deepStrictEqual(run.steps.filter((s) => s.success).map((s) => s.tool).sort(), ['create_task', 'get_project_summary'])
      assert.deepStrictEqual((await Task.find().sort({ name: 1 }).lean()).map((t) => t.name), ['New', 'Old'])
      assert.deepStrictEqual(offered(0).sort(), ['create_task', 'get_project_summary', 'update_plan'])
      assert.doesNotMatch(JSON.stringify(sent[0]), /\d+ issues/)
    })

    it('stops being allowed as soon as the role changes', async () => {
      await setRole('admin', [])
      const wait = held(turn(callTool('create_task', { name: 'Second' })))
      turns = [turn(callTool('create_task', { name: 'First' })), wait, say('ok')]
      const job = ask('two tasks')
      await wait.reached
      await setRole('Client', defaultPermissionsForRole('Client'))
      wait.release()
      assert.deepStrictEqual((await job).steps.map((s) => s.success), [true, false])
      assert.strictEqual(await Task.countDocuments(), 1)
    })

    it('keeps the checklist responsibility rule', async () => {
      await setRole('Contractor', ['equipment.checklists.update'])
      const eq = await Equipment.create({ projectId, tag: 'P-2', title: 'P-2', type: 'Pump', checklists: [{ number: 1, title: 'Install', responsible: 'TAB', questions: [] }] })
      const edit = (fields) => callTool('update_checklist_section', { record_type: 'equipment', id: String(eq._id), section_number: '1', ...fields })
      turns = [turn(edit({ responsible: 'Contractor' }), edit({ notes: 'n' })), say('ok')]
      assert.deepStrictEqual((await ask('take over')).steps.map((s) => s.success), [false, true])
      assert.strictEqual((await Equipment.findById(eq._id).lean()).checklists[0].responsible, 'TAB')
    })
  })
})
