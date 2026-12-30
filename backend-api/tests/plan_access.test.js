const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// What each plan allows, on the website and through the Agent.
describe('Plan access', function () {
  this.timeout(30000)
  const plans = require('../config/plans')
  const { getPlan } = require('../middleware/planGuard')
  const { loadAccess, allowedTools, describeLimits } = require('../utils/agentPermissions')
  const { getClaudeTools } = require('../utils/agentTools')
  const { runToolCalls } = require('../utils/agentRunner')
  const planOf = (key) => plans.find((p) => p.key === key)
  let app, Project, Space, Activity, Equipment, Template, owner, projectId, env
  const limits = {}

  const call = (method, path, body) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${owner.token}`).send(body)
  const use = (key) => Project.updateOne({ _id: projectId }, { $set: { subscriptionTier: key, subscriptionFeatures: planOf(key).features } })
  const run = async (...calls) => (await runToolCalls(calls.map(([name, input], i) => ({ id: String(i), name, input })), {
    projectId, ledger: [], loadAccess: () => loadAccess(owner.id, projectId),
  })).map((r) => r.result)

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    Space = require('../models/space')
    Activity = require('../models/activity')
    Equipment = require('../models/equipment')
    Template = require('../models/template')
    // eslint-disable-next-line no-await-in-loop
    while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 50))
    await clearDb()
    const r = await withCsrf(request(app).post('/api/users/register')).send({ email: 'owner@example.com', password: 'password123', firstName: 'Olive', lastName: 'L', company: 'T' })
    owner = { token: r.body.accessToken, id: r.body.user._id }
    projectId = (await call('post', '/api/projects', { userId: owner.id, name: 'P', client: 'C' })).body._id
    await Project.updateOne({ _id: projectId }, { $set: { isActive: true } })
    for (const p of plans) limits[p.key] = { ...p.limits }
  })
  beforeEach(() => {
    env = process.env.NODE_ENV
    process.env.NODE_ENV = 'development' // plans aren't enforced in test mode
  })
  afterEach(async () => {
    process.env.NODE_ENV = env
    for (const p of plans) Object.assign(p.limits, limits[p.key])
    await Promise.all([Space, Activity, Equipment, Template].map((M) => M.deleteMany({})))
  })
  after(async () => {
    await clearDb()
    await mongoose.disconnect()
  })

  it('keeps a project on its plan when only the AI flag is on', () => {
    for (const key of ['basic', 'standard', 'premium']) {
      assert.strictEqual(getPlan({ stripePriceId: 'price_unknown', subscriptionTier: key, subscriptionFeatures: planOf(key).features }).key, key)
    }
    // Saved before every plan had AI.
    assert.strictEqual(getPlan({ subscriptionTier: 'basic', subscriptionFeatures: { issues: true, equipment: true, ai: false } }).key, 'basic')
    // An old premium project whose tier was never updated.
    assert.strictEqual(getPlan({ subscriptionTier: 'basic', subscriptionFeatures: { issues: true, tasks: true, ai: true } }).key, 'premium')
  })

  it('offers AI on every plan, even to projects saved with it off', async () => {
    for (const key of ['basic', 'standard', 'premium']) {
      await use(key)
      await Project.updateOne({ _id: projectId }, { $set: { 'subscriptionFeatures.ai': key === 'premium' } })
      const status = await call('get', `/api/ai/status?projectId=${projectId}`)
      assert.strictEqual(status.status, 200, JSON.stringify(status.body))
      assert.deepStrictEqual(status.body.plan, { key, allowsAi: true })
      assert.strictEqual(status.body.ai.reason, 'AI_DISABLED')
      assert.strictEqual((await call('get', `/api/projects/${projectId}/ai`)).status, 200)
      assert.strictEqual((await call('get', `/api/agent/history?projectId=${projectId}`)).status, 200)
    }
  })

  it('gives the Agent only the tools the plan includes', async () => {
    const names = async (key) => {
      await use(key)
      return (await allowedTools(await loadAccess(owner.id, projectId), getClaudeTools())).map((t) => t.name)
    }
    const all = getClaudeTools().map((t) => t.name)
    assert.deepStrictEqual(await names('premium'), all)
    const standard = await names('standard')
    assert.ok(standard.includes('create_space') && standard.includes('create_activity'))
    assert.ok(!standard.some((n) => /task|system|template/.test(n)), standard.join())
    const basic = await names('basic')
    assert.ok(basic.includes('create_issue') && basic.includes('create_equipment') && basic.includes('add_checklist_section'))
    assert.ok(!basic.some((n) => /task|system|template|space|activit/.test(n)), basic.join())
  })

  it('refuses Agent calls outside the plan and says why', async () => {
    await use('basic')
    const [template, content, issue] = await run(
      ['create_template', { title: 'T', tag: 'T', type: 'AHU' }],
      ['add_checklist_section', { record_type: 'template', id: String(new mongoose.Types.ObjectId()), title: 'S' }],
      ['create_issue', { title: 'I', description: 'D' }],
    )
    assert.match(template.error, /plan doesn't include templates/)
    assert.match(content.error, /plan doesn't include templates/)
    assert.strictEqual(issue.success, true)
    assert.strictEqual(await Template.countDocuments({}), 0)
    const access = await loadAccess(owner.id, projectId)
    const text = await describeLimits(access)
    assert.match(text, /plan doesn't include tasks, activities, spaces, systems, templates/)
    assert.ok(!/What this person may do/.test(text), 'the plan is not blamed on the role')
    await use('premium')
    assert.strictEqual(await describeLimits(await loadAccess(owner.id, projectId)), '')
  })

  it('holds the Agent to the plan\'s limits, also for calls made together', async () => {
    await use('basic')
    planOf('basic').limits.equipment = 3
    const eq = (tag) => ['create_equipment', { tag, title: tag, type: 'AHU' }]
    const results = await run(eq('A'), eq('B'), eq('C'), eq('D'), eq('E'))
    assert.strictEqual(results.filter((r) => r.success).length, 3)
    assert.match(results.find((r) => !r.success).error, /Basic plan allows 3 equipment/)
    assert.strictEqual(await Equipment.countDocuments({ projectId }), 3)
  })

  it('counts only new tags when the Agent builds from a template', async () => {
    await use('premium')
    planOf('premium').limits.equipment = 3
    const template = await Template.create({ projectId, title: 'VAV', tag: 'VAV', type: 'VAV' })
    const build = (...tags) => run(['create_equipment_from_template', { templateId: String(template._id), items: tags.map((tag) => ({ tag })) }])
    assert.strictEqual((await build('V1', 'V2'))[0].success, true)
    assert.match((await build('V3', 'V4'))[0].error, /room for 1 more/)
    assert.strictEqual((await build('V1', 'V2', 'V3'))[0].count, 1)
    assert.strictEqual(await Equipment.countDocuments({ projectId }), 3)
  })

  it('enforces the limits on spaces and activities', async () => {
    await use('standard')
    Object.assign(planOf('standard').limits, { spaces: 1, activities: 1 })
    const space = () => call('post', '/api/spaces', { projectId, tag: 'R', title: 'Room', type: 'Room' })
    const activity = () => call('post', '/api/activities', { projectId, name: 'Visit', type: 'Site Visit Review', startDate: '2026-01-01', endDate: '2026-01-02' })
    for (const create of [space, activity]) {
      const first = await create()
      assert.ok(first.status < 300, `${first.status} ${JSON.stringify(first.body)}`)
      const second = await create()
      assert.strictEqual(second.status, 402)
      assert.strictEqual(second.body.code, 'PLAN_LIMIT_REACHED')
    }
    await use('basic')
    assert.strictEqual((await space()).body.code, 'FEATURE_NOT_IN_PLAN')
    assert.strictEqual((await activity()).body.code, 'FEATURE_NOT_IN_PLAN')
  })
})
