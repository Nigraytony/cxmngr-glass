const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

describe('Project AI settings', function () {
  this.timeout(30000)
  const realFetch = global.fetch
  const oldEncKey = process.env.AI_ENCRYPTION_KEY
  let app, Project, token, projectId

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    process.env.AI_ENCRYPTION_KEY = 'a'.repeat(64)
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    const deadline = Date.now() + 10000
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 100))
    }
    await clearDb()
    const user = await withCsrf(request(app).post('/api/users/register'))
      .send({ email: 'owner@example.com', password: 'password123', firstName: 'O', lastName: 'U', company: 'T' })
    token = user.body.accessToken
    const project = await withCsrf(request(app).post('/api/projects')).set('Authorization', `Bearer ${token}`)
      .send({ userId: user.body.user._id, name: 'AI Project', client: 'Client' })
    projectId = project.body._id
    await Project.findByIdAndUpdate(projectId, { $set: { isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { ai: true } } })
  })
  afterEach(() => { global.fetch = realFetch })
  after(async () => {
    if (oldEncKey === undefined) delete process.env.AI_ENCRYPTION_KEY
    else process.env.AI_ENCRYPTION_KEY = oldEncKey
    await clearDb()
    await mongoose.disconnect()
  })

  const call = (method, path, body) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${token}`).send(body)
  const settings = (body) => call('put', `/api/projects/${projectId}/ai`, body)

  it('keeps a key with its provider when the provider changes', async () => {
    let r = await settings({ enabled: true, provider: 'openai', apiKey: 'sk-openai' })
    assert.strictEqual(r.status, 200, JSON.stringify(r.body))
    assert.strictEqual(r.body.model, 'gpt-6.2-sol')
    assert.strictEqual(r.body.hasKey, true)
    assert.ok(!JSON.stringify(r.body).includes('sk-openai'))

    r = await settings({ provider: 'claude' })
    assert.strictEqual(r.body.hasKey, false)
    assert.strictEqual(r.body.model, 'claude-opus-5-6')
    const status = await call('get', `/api/ai/status?projectId=${projectId}`)
    assert.strictEqual(status.body.ai.canChat, false)
    assert.strictEqual(status.body.ai.reason, 'AI_NOT_CONFIGURED')

    const chat = await call('post', '/api/agent/chat', { projectId, message: 'hi' })
    assert.strictEqual(chat.status, 501)
    assert.match(chat.body.error, /own Anthropic Claude API key/)

    r = await settings({ provider: 'openai' })
    assert.strictEqual(r.body.hasKey, true, 'the key works again after switching back')
  })

  it('treats a key saved before keyProvider as the old provider\'s', async () => {
    await settings({ provider: 'openai', apiKey: 'sk-openai' })
    await Project.updateOne({ _id: projectId }, { $unset: { 'ai.keyProvider': 1 } })
    const r = await settings({ provider: 'gemini' })
    assert.strictEqual(r.body.hasKey, false)
  })

  it('lists models with an unsaved key, and refuses without one', async () => {
    await settings({ provider: 'openai', apiKey: 'sk-openai' })
    let auth
    global.fetch = async (_url, o) => { auth = o.headers.Authorization; return new Response(JSON.stringify({ data: [{ id: 'gpt-6.3-astra' }] }), { status: 200 }) }
    let r = await call('post', `/api/projects/${projectId}/ai/models`, { provider: 'openai' })
    assert.deepStrictEqual(r.body.models.map((m) => m.id), ['gpt-6.3-astra'])
    assert.strictEqual(auth, 'Bearer sk-openai')
    r = await call('post', `/api/projects/${projectId}/ai/models`, { provider: 'openai', apiKey: 'sk-draft' })
    assert.strictEqual(auth, 'Bearer sk-draft')
    r = await call('post', `/api/projects/${projectId}/ai/models`, { provider: 'gemini' })
    assert.strictEqual(r.status, 400)
    assert.strictEqual(r.body.code, 'AI_NOT_CONFIGURED')
  })

  it('tests the key against the chosen model and records it', async () => {
    await settings({ enabled: true, provider: 'gemini', apiKey: 'g-key', model: 'gemini-4-carbon' })
    let url
    global.fetch = async (u) => { url = String(u); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }), { status: 200 }) }
    let r = await call('post', `/api/projects/${projectId}/ai/test`, {})
    assert.strictEqual(r.status, 200, JSON.stringify(r.body))
    assert.match(url, /gemini-4-carbon:generateContent$/)
    global.fetch = async () => new Response(JSON.stringify({ error: { message: 'API key not valid.' } }), { status: 400 })
    r = await call('post', `/api/projects/${projectId}/ai/test`, {})
    assert.strictEqual(r.status, 400)
    assert.match(r.body.error, /rejected the API key/)
  })

  it('rejects an unknown provider', async () => {
    assert.strictEqual((await settings({ provider: 'mystery' })).status, 400)
  })
})
