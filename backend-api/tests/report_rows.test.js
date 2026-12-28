const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// The custom report and list reports read these lists.
describe('List rows used by reports', function () {
  this.timeout(30000)
  let app, token, projectId

  const ok = async (method, path, body) => {
    const r0 = request(app)[method](path).set('Authorization', `Bearer ${token}`)
    const r = await (method === 'get' ? r0 : withCsrf(r0).send(body))
    assert(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const rows = async (name, query = '&includeDetails=1') => (await ok('get', `/api/${name}?projectId=${projectId}${query}`)).items

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded yet */ }
    app = require('../index.js')
    await mongoose.connection.asPromise()
  })
  after(async () => { try { await mongoose.disconnect() } catch (e) { /* closed */ } })
  beforeEach(async () => {
    await clearDb()
    const r = await withCsrf(request(app).post('/api/users/register')).send({ email: 'ann@example.com', password: 'password123', firstName: 'Ann', lastName: 'Test', company: 'TestCo' })
    token = r.body.accessToken
    projectId = String((await ok('post', '/api/projects', { name: 'Hall', client: 'C' }))._id)
  })

  it('counts the open issues of equipment, however they are linked, once each', async () => {
    const eq = await ok('post', '/api/equipment', { projectId, tag: 'B-1', title: 'Boiler', type: 'boiler' })
    await ok('post', '/api/equipment', { projectId, tag: 'B-2', title: 'Boiler', type: 'boiler' })
    const issue = async (extra) => String((await ok('post', '/api/issues', { projectId, title: 't', description: 'd', type: 'Deficiency', ...extra }))._id)
    const both = await issue({ assetId: eq._id, equipmentIds: [eq._id] })
    await issue({ equipmentIds: [eq._id] })
    const linked = await issue({})
    await issue({ assetId: eq._id, status: 'Cancelled' })
    await issue({})
    await ok('patch', `/api/equipment/${eq._id}`, { issues: [both, linked] })
    const byTag = Object.fromEntries((await rows('equipment')).map((r) => [r.tag, r]))
    assert.strictEqual(byTag['B-1'].openIssuesCount, 3)
    assert.strictEqual(byTag['B-2'].openIssuesCount, 0)
  })

  it('includes the description and attributes when asked, and stays light otherwise', async () => {
    const extra = { description: 'Gas fired', attributes: [{ key: 'Model', value: 'ZF900' }] }
    await ok('post', '/api/equipment', { projectId, tag: 'B-1', title: 'Boiler', type: 'boiler', ...extra })
    await ok('post', '/api/templates', { projectId, tag: 'T-1', title: 'Boiler', type: 'boiler', ...extra })
    for (const name of ['equipment', 'templates']) {
      const [full] = await rows(name)
      assert.strictEqual(full.description, 'Gas fired', name)
      const [light] = await rows(name, '')
      assert.strictEqual(light.description, undefined, name)
    }
    assert.strictEqual((await rows('equipment'))[0].attributes[0].value, 'ZF900')
  })

  it('counts progress from real checklist items and tests only', async () => {
    await ok('post', '/api/equipment', { projectId, tag: 'B-1', title: 'Boiler', type: 'boiler' })
    await ok('post', '/api/equipment', {
      projectId, tag: 'B-2', title: 'Boiler', type: 'boiler',
      checklists: [{ number: 1, title: 'C', questions: [{ number: 1, question_text: 'a', done: true }, { number: 2, question_text: 'b' }] }],
      functionalTests: [{ number: 1, name: 'F', pass: true }, { number: 2, name: 'G' }],
    })
    const a = await ok('get', `/api/equipment/analytics?projectId=${projectId}`)
    assert.deepStrictEqual(a.checklistProgress, { answeredQuestions: 1, totalQuestions: 2, pct: 50 })
    assert.strictEqual(a.fptProgress.totalTests, 2)
    assert.strictEqual(a.fptProgress.passTests, 1)
  })

  it('counts checklist answers of systems the same way, for this project only', async () => {
    const System = require('../models/system')
    const url = `/api/systems/project/${projectId}/checklist-progress`
    assert.deepStrictEqual(await ok('get', url), { answeredQuestions: 0, totalQuestions: 0, pct: 0 })
    const questions = [{ answer: 'yes' }, { answer: 'na' }, { answer: null }, { answer: '' }, { question_text: 'x' }, { is_complete: true }]
    await System.create({ projectId, tag: 'S-1', name: 'S', checklists: [{ title: 'A', questions }, { title: 'Empty', questions: [] }] })
    await System.create({ projectId, tag: 'S-2', name: 'S' })
    await System.create({ projectId: new (require('mongoose').Types.ObjectId)(), tag: 'S-3', name: 'S', checklists: [{ questions }] })
    assert.deepStrictEqual(await ok('get', url), { answeredQuestions: 3, totalQuestions: 6, pct: 50 })
  })
})
