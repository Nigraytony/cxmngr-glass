const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// What it takes to set up a project from a commissioning plan.
describe('Agent tools — records from a Cx Plan', function () {
  this.timeout(30000)
  let app, Project, executeTool, token, userId, projectId
  const call = (method, path, body) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${token}`).send(body)
  const run = (tool, input) => executeTool(tool, input, { projectId, access: { user: { _id: userId }, can: async () => true } })
  const made = async (tool, input) => {
    const r = await run(tool, input)
    assert.strictEqual(r.success, true, r.error)
    return r.record
  }
  const PLAN = '<div data-cx-plan-marker="team-start"></div><h2>Team</h2><div data-cx-plan-marker="team-end"></div>'

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    ;({ executeTool } = require('../utils/agentTools'))
    const deadline = Date.now() + 10000
    // eslint-disable-next-line no-await-in-loop
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
    await clearDb()
    const user = await withCsrf(request(app).post('/api/users/register')).send({ email: 'cxa@example.com', password: 'password123', firstName: 'C', lastName: 'A', company: 'T' })
    token = user.body.accessToken
    userId = user.body.user._id
    projectId = (await call('post', '/api/projects', { userId, name: 'Plan', client: 'C' })).body._id
    await Project.findByIdAndUpdate(projectId, { $set: { isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { activities: true, tasks: true } } })
  })
  after(() => mongoose.disconnect())

  it('leaves out dates that are not known', async () => {
    const a = await made('create_activity', { name: 'TAB report review', type: 'Test and Balance Review' })
    assert.strictEqual(a.startDate, null)
    assert.strictEqual(a.endDate, null)
    const t = await made('create_task', { name: 'Issue PFCs', start: '', end: 'TBD' })
    assert(!t.start && !t.end)
    const due = await made('create_task', { name: 'Report', end: '2027-03-01' })
    assert(!due.start)
    assert.strictEqual(due.end.toISOString(), '2027-03-01T12:00:00.000Z') // the same day in every time zone
  })

  it('keeps known dates, can remove them, and explains a bad one', async () => {
    const a = await made('create_activity', { name: '60% design review', type: 'Design Review', startDate: '2026-11-09' })
    assert.strictEqual(a.endDate.toISOString(), '2026-11-09T00:00:00.000Z')
    const same = await made('update_activity', { id: String(a._id), startDate: '', name: '60% review' })
    assert.strictEqual(same.startDate.toISOString(), '2026-11-09T00:00:00.000Z')
    const cleared = await made('update_activity', { id: String(a._id), startDate: 'TBD', endDate: 'TBD' })
    assert.strictEqual(cleared.startDate, null)
    const bad = await run('create_task', { name: 'X', start: 'After submittal approval' })
    assert.strictEqual(bad.success, false)
    assert.match(bad.error, /Leave it out/)
  })

  it('creates an activity from its name alone, as a draft of the person asking', async () => {
    const a = await made('create_activity', { name: 'Kickoff' })
    assert.strictEqual(a.type, 'Site Visit Review')
    assert.strictEqual(a.status, 'draft')
    assert.strictEqual(String(a.createdBy), String(userId))
  })

  it('keeps the Cx Plan markers, from the Agent and from the website', async () => {
    const a = await made('create_activity', { name: 'Cx Plan', type: 'Cx Plan', descriptionHtml: PLAN })
    assert.strictEqual(a.descriptionHtml, PLAN)
    const legacy = '<!-- cx-plan:team-start --><h2>Team</h2><!-- cx-plan:team-end -->'
    assert.strictEqual((await made('update_activity', { id: String(a._id), descriptionHtml: legacy })).descriptionHtml, PLAN)
    const url = `/api/activities/${a._id}`
    const dirty = `${PLAN}<div onclick="x()" data-cx-plan-marker="a b" class="c">hi</div><script>x()</script>`
    const r = await call('patch', url, { descriptionHtml: dirty, startDate: null })
    assert.strictEqual(r.status, 200, JSON.stringify(r.body))
    const saved = (await call('get', url)).body
    assert.strictEqual(saved.descriptionHtml, `${PLAN}<div>hi</div>`)
    assert.strictEqual(saved.startDate, null)
    const posted = await call('post', '/api/activities', { projectId, name: 'P', type: 'Cx Plan', startDate: null, endDate: null, descriptionHtml: PLAN })
    assert.strictEqual(posted.status, 201, JSON.stringify(posted.body))
    assert.strictEqual(posted.body.descriptionHtml, PLAN)
    assert.strictEqual(posted.body.startDate, null)
  })

  it('counts undated activities as unspecified, not in the month they were made', async () => {
    const r = await call('get', `/api/activities/analytics?projectId=${projectId}`)
    assert.strictEqual(r.status, 200, JSON.stringify(r.body))
    assert.match(JSON.stringify(r.body), /Unspecified/)
  })
})
