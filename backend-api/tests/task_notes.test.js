const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// Tasks have one text field, the notes. Older apps and files still send a description.
describe('Task notes', function () {
  this.timeout(30000)
  let app, Project, Task, notes, tools, token, userId, projectId
  const call = (method, path, body) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${token}`).send(body)
  const run = (tool, input) => tools.executeTool(tool, input, { projectId, access: { user: { _id: userId }, can: async () => true } })
  const saved = (id) => Task.collection.findOne({ _id: new mongoose.Types.ObjectId(String(id)) })

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    Task = require('../models/task')
    notes = require('../utils/taskNotes')
    tools = require('../utils/agentTools')
    // eslint-disable-next-line no-await-in-loop
    while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 50))
    await clearDb()
    const user = await withCsrf(request(app).post('/api/users/register')).send({ email: 'cxa@example.com', password: 'password123', firstName: 'C', lastName: 'A', company: 'T' })
    token = user.body.accessToken
    userId = user.body.user._id
    projectId = (await call('post', '/api/projects', { userId, name: 'P', client: 'C' })).body._id
    await Project.updateOne({ _id: projectId }, { $set: { isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { activities: true, tasks: true, templates: true } } })
  })
  after(async () => {
    await clearDb()
    await mongoose.disconnect()
  })

  it('joins two texts without repeating one', () => {
    assert.strictEqual(notes.joinNotes('A', ''), 'A')
    assert.strictEqual(notes.joinNotes(undefined, ' B '), 'B')
    assert.strictEqual(notes.joinNotes('A', 'B'), 'A\n\nB')
    assert.strictEqual(notes.joinNotes('Check valves', 'Check valves twice'), 'Check valves twice')
    assert.strictEqual(notes.joinNotes('Check valves twice', 'Check valves'), 'Check valves twice')
  })

  it('moves the descriptions of saved tasks, once', async () => {
    const project = new mongoose.Types.ObjectId(String(projectId))
    const base = { projectId: project, name: 'Old' }
    const rows = [
      { ...base, description: 'From the Agent' },
      { ...base, description: 'From the Agent', notes: '' },
      { ...base, description: 'From the Agent', notes: null },
      { ...base, description: 'From the Agent', notes: 'By hand' },
      { ...base, description: '', notes: 'By hand' },
      { ...base, notes: 'By hand' },
    ]
    const { insertedIds } = await Task.collection.insertMany(rows)
    assert.strictEqual(await notes.moveDescriptionsToNotes(), 4)
    assert.strictEqual(await notes.moveDescriptionsToNotes(), 0)
    const after = await Promise.all(Object.values(insertedIds).map(saved))
    assert.deepStrictEqual(after.map((t) => t.notes), ['From the Agent', 'From the Agent', 'From the Agent', 'From the Agent\n\nBy hand', 'By hand', 'By hand'])
    assert.ok(after.every((t) => !t.description))
    await Task.deleteMany({ projectId })
  })

  it('keeps what an older app sends as a description', async () => {
    const made = await call('post', '/api/tasks', { projectId, name: 'Kickoff', description: 'Invite <b>everyone</b>' })
    assert.strictEqual(made.status, 201)
    assert.strictEqual(made.body.notes, 'Invite everyone')
    const id = made.body._id
    await call('patch', `/api/tasks/${id}`, { description: 'Book a room' })
    assert.strictEqual((await saved(id)).notes, 'Book a room\n\nInvite everyone')
    await call('patch', `/api/tasks/${id}`, { description: '', notes: 'Done' })
    assert.strictEqual((await saved(id)).notes, 'Done')
    await call('patch', `/api/tasks/${id}`, { status: 'Completed' })
    assert.strictEqual((await saved(id)).notes, 'Done')
    assert.strictEqual((await saved(id)).description, undefined)
    const found = await call('get', `/api/tasks?projectId=${projectId}&q=done`)
    assert.deepStrictEqual(found.body.tasks.map((t) => t.name), ['Kickoff'])
  })

  it('imports files that still have a description column', async () => {
    const { importCsvTasks } = require('../routes/tasks')
    const [a, b] = await importCsvTasks({ projectId, csv: 'taskId,name,description,notes\n901,Design,Design phase,Review docs\n902,Build,Build phase,' })
    assert.strictEqual(a.notes, 'Design phase\n\nReview docs')
    assert.strictEqual(b.notes, 'Build phase')
  })

  it('lets the Agent read and write the notes', async () => {
    const { record } = await run('create_task', { name: 'Walkthrough', notes: 'Bring the checklist' })
    assert.strictEqual((await saved(record._id)).notes, 'Bring the checklist')

    const long = 'Everything the team wrote. '.repeat(400).trim()
    await run('update_task', { id: String(record._id), notes: long })
    const read = tools.compactForModel('get_task', await run('get_task', { id: String(record._id) }))
    assert.strictEqual(read.record.notes, long)
    await run('update_task', { id: String(record._id), status: 'In Progress' })
    assert.strictEqual((await saved(record._id)).notes, long)

    const list = await run('list_tasks', { search: 'the team wrote' })
    assert.deepStrictEqual(list.records.map((t) => t.name), ['Walkthrough'])
    assert.strictEqual(list.records[0].notes, undefined)
    assert.strictEqual((await run('get_task', { id: String(new mongoose.Types.ObjectId()) })).success, false)

    for (const t of tools.getClaudeTools().filter((x) => /^(create|update)_task$/.test(x.name))) {
      assert.ok(t.input_schema.properties.notes && !t.input_schema.properties.description, t.name)
    }
  })
})
