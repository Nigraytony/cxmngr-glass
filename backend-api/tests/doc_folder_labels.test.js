const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

describe('Readable folder names in Documents', function () {
  this.timeout(30000)
  let app, token, projectId

  const ok = async (method, path, body) => {
    const r0 = request(app)[method](path).set('Authorization', `Bearer ${token}`)
    const r = await (method === 'get' ? r0 : withCsrf(r0).send(body))
    assert(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const folder = async (name, parentId = null) => (await ok('post', `/api/projects/${projectId}/docs/folders`, { name, parentId })).folder.id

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

  it('names a record folder after its record and keeps the stored name', async () => {
    const eq = await ok('post', '/api/equipment', { projectId, tag: 'B-1', title: 'Boiler', type: 'boiler' })
    const issue = await ok('post', '/api/issues', { projectId, title: 'Leak', description: 'd', type: 'Deficiency' })
    const other = String((await ok('post', '/api/projects', { name: 'Other', client: 'C' }))._id)
    const foreign = await ok('post', '/api/equipment', { projectId: other, tag: 'SECRET', title: 'x', type: 'boiler' })
    const top = await folder('Attachments')
    const eqs = await folder('Equipment', top)
    const own = await folder(String(eq._id), eqs)
    await folder('Manuals', own)
    await folder(String(foreign._id), eqs)
    await folder(String(issue._id), await folder('Issue', top))
    await folder('Cx Plan')

    const { root } = await ok('get', `/api/projects/${projectId}/docs/folders/tree`)
    const flat = []
    const walk = (n) => { for (const c of n.children) { flat.push(c); walk(c) } }
    walk(root)
    const b1 = flat.find((f) => f.id === own)
    assert.strictEqual(b1.name, String(eq._id))
    assert.strictEqual(b1.label, 'B-1 – Boiler')
    assert.strictEqual(b1.isRecord, true)
    const paths = flat.map((f) => f.labelPath)
    assert(paths.includes('Attachments/Equipment/B-1 – Boiler/Manuals'), paths.join('\n'))
    assert(paths.includes(`Attachments/Issue/#${issue.number} – Leak`), paths.join('\n'))
    assert(paths.includes('Cx Plan'))
    // Another project's record is never named.
    assert(paths.includes(`Attachments/Equipment/Unknown equipment (${String(foreign._id).slice(-6)})`), paths.join('\n'))
  })
})
