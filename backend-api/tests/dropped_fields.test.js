const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

describe('Fields the save routes used to drop', function () {
  this.timeout(30000)
  let app, ann, bob, projectId

  const as = (who, method, path, body) => {
    const r = request(app)[method](path).set('Authorization', `Bearer ${who.token}`)
    return method === 'get' ? r : withCsrf(r).send(body)
  }
  const ok = async (...args) => { const r = await as(...args); assert(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body }
  const register = async (firstName) => {
    const email = `${firstName.toLowerCase()}@example.com`
    const r = await withCsrf(request(app).post('/api/users/register')).send({ email, password: 'password123', firstName, lastName: 'Test', company: 'TestCo' })
    assert.strictEqual(r.status, 201)
    return { token: r.body.accessToken, id: String(r.body.user._id), email }
  }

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
    ann = await register('Ann')
    bob = await register('Bob')
    projectId = String((await ok(ann, 'post', '/api/projects', { name: 'Hall', client: 'C' }))._id)
    await mongoose.model('Project').updateOne({ _id: projectId }, { $push: { team: { _id: bob.id, email: bob.email, firstName: 'Bob', lastName: 'Test', role: 'admin' } } })
  })

  describe('activity comments', () => {
    let url
    beforeEach(async () => { url = `/api/activities/${(await ok(ann, 'post', '/api/activities', { projectId, name: 'Visit' }))._id}` })
    const load = async () => (await ok(ann, 'get', url)).comments
    const texts = async () => (await load()).map((c) => c.text)

    it('saves a comment under the signed-in user, whatever the request claims', async () => {
      await ok(ann, 'patch', url, { comments: [{ text: ' First ', userId: bob.id, name: 'Bob Test', createdAt: '2026-01-02T03:04:05.000Z' }] })
      const [c] = await load()
      assert.strictEqual(c.text, 'First')
      assert.strictEqual(String(c.userId), ann.id)
      assert.strictEqual(c.name, 'Ann Test')
      assert.strictEqual(c.createdAt, '2026-01-02T03:04:05.000Z')
    })

    it('never deletes a comment because a request left it out', async () => {
      await ok(ann, 'patch', url, { comments: [{ text: 'Keep me' }] })
      await ok(ann, 'patch', url, { name: 'Renamed', comments: [] })
      await ok(bob, 'patch', url, { comments: [{ text: 'Second' }] })
      assert.deepStrictEqual(await texts(), ['Keep me', 'Second'])
    })

    it('does not add a comment twice when it is sent again without its id', async () => {
      const mine = { userId: ann.id, text: 'Once', createdAt: '2026-01-02T03:04:05.000Z' }
      await ok(ann, 'patch', url, { comments: [mine] })
      await ok(ann, 'patch', url, { comments: [mine, { userId: ann.id, text: 'Two', createdAt: '2026-01-02T03:05:05.000Z' }] })
      assert.deepStrictEqual(await texts(), ['Once', 'Two'])
    })

    it('lets authors edit their own comments only', async () => {
      await ok(ann, 'patch', url, { comments: [{ text: 'Mine' }] })
      const [c] = await load()
      assert.strictEqual((await as(bob, 'patch', url, { comments: [{ ...c, text: 'Forged' }] })).status, 403)
      await ok(ann, 'patch', url, { comments: [{ ...c, text: 'Edited', userId: bob.id }] })
      const [after] = await load()
      assert.deepStrictEqual([after.text, String(after.userId), after._id], ['Edited', ann.id, c._id])
    })

    it('removes a comment on request, and an old copy does not bring it back', async () => {
      await ok(ann, 'patch', url, { comments: [{ text: 'A' }, { text: 'B' }] })
      const old = await load()
      await ok(ann, 'patch', url, { comments: [old[1], { _id: old[0]._id, removed: true }] })
      await ok(ann, 'patch', url, { name: 'Again', comments: old })
      assert.deepStrictEqual(await texts(), ['B'])
    })

    it('refuses bad input and stale versions', async () => {
      for (const comments of ['x', [{ text: '' }], [{ text: 'x'.repeat(10001) }], [null]]) {
        assert.strictEqual((await as(ann, 'patch', url, { comments })).status, 400)
      }
      const { __v } = await ok(ann, 'get', url)
      await ok(ann, 'patch', url, { comments: [{ text: 'A' }], __v })
      assert.strictEqual((await as(bob, 'patch', url, { comments: [{ text: 'B' }], __v })).status, 409)
      assert.deepStrictEqual(await texts(), ['A'])
    })
  })

  describe('activity LEED fields', () => {
    const leed = { phase: 'design', milestone: '50% CD', samplePercentage: 10, backcheckComplete: true }
    const pick = (a) => Object.fromEntries(Object.keys(leed).map((k) => [k, a[k]]))
    const create = async (fields = {}) => `/api/activities/${(await ok(ann, 'post', '/api/activities', { projectId, name: 'Visit', ...fields }))._id}`

    it('saves them on create and update, and reads them back', async () => {
      assert.deepStrictEqual(pick(await ok(ann, 'get', await create(leed))), leed)
      const url = await create()
      await ok(ann, 'patch', url, leed)
      assert.deepStrictEqual(pick(await ok(ann, 'get', url)), leed)
      assert.deepStrictEqual(pick(await ok(ann, 'get', `${url}?light=true`)), leed)
      await ok(ann, 'patch', url, { name: 'Renamed' })
      assert.deepStrictEqual(pick(await ok(ann, 'get', url)), leed)
    })

    it('can be cleared the way the form clears them', async () => {
      const url = await create(leed)
      await ok(ann, 'patch', url, { phase: null, milestone: '', samplePercentage: '', backcheckComplete: false })
      assert.deepStrictEqual(pick(await ok(ann, 'get', url)), { phase: null, milestone: '', samplePercentage: null, backcheckComplete: false })
    })

    it('refuses values that make no sense', async () => {
      const url = await create()
      for (const bad of [{ phase: 'nope' }, { samplePercentage: 101 }, { samplePercentage: -1 }, { samplePercentage: 'ten' }]) {
        assert.strictEqual((await as(ann, 'patch', url, bad)).status, 400, JSON.stringify(bad))
        assert.strictEqual((await as(ann, 'post', '/api/activities', { projectId, name: 'Bad', ...bad })).status, 400, JSON.stringify(bad))
      }
    })

    it('puts the activity under its phase, with its milestone, in the Final Report', async () => {
      const url = await create({ type: 'Site Visit Review', phase: 'design', milestone: '50% CD' })
      await ok(ann, 'get', `/api/projects/${projectId}/final-report`)
      const { data } = await ok(ann, 'post', `/api/projects/${projectId}/final-report/sections/activities-by-phase/refresh`, {})
      const row = data.groups.find((g) => g.phase === 'design').rows.find((r) => url.endsWith(String(r._id)))
      assert.strictEqual(row.milestone, '50% CD')
    })
  })

  describe('equipment issue links', () => {
    let url
    const issue = async (pid = projectId) => String((await ok(ann, 'post', '/api/issues', { projectId: pid, title: 'I', description: 'd', type: 'Deficiency' }))._id)
    const links = async () => (await ok(ann, 'get', url)).issues.map(String)
    beforeEach(async () => { url = `/api/equipment/${(await ok(ann, 'post', '/api/equipment', { projectId, tag: 'AHU-1', title: 'AHU', type: 'AHU' }))._id}` })

    it('links and unlinks issues', async () => {
      const [a, b] = [await issue(), await issue()]
      await ok(ann, 'patch', url, { issues: [a, b, a] })
      assert.deepStrictEqual(await links(), [a, b])
      await ok(ann, 'patch', url, { title: 'Renamed' })
      assert.deepStrictEqual(await links(), [a, b])
      await ok(ann, 'patch', url, { issues: [b] })
      assert.deepStrictEqual(await links(), [b])
    })

    it('refuses issues of another project and invalid ids', async () => {
      const other = String((await ok(ann, 'post', '/api/projects', { name: 'Other', client: 'C' }))._id)
      assert.strictEqual((await as(ann, 'patch', url, { issues: [await issue(other)] })).status, 400)
      assert.strictEqual((await as(ann, 'patch', url, { issues: ['nope'] })).status, 400)
      assert.deepStrictEqual(await links(), [])
    })

    it('clears the equipment on the issue when unlinked', async () => {
      const a = await issue()
      const eid = url.split('/').pop()
      await ok(ann, 'patch', `/api/issues/${a}`, { assetId: eid })
      await ok(ann, 'patch', `/api/issues/${a}`, { assetId: null })
      assert(!(await ok(ann, 'get', `/api/issues/${a}`)).assetId)
    })
  })
})
