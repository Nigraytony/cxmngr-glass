const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')
const mailSpy = require('./mailSpy')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// The AI included in paid Premium projects, on Cxma's own (here fake) key.
describe('Included AI', function () {
  this.timeout(30000)
  const realFetch = global.fetch
  const ENV = { AI_ENCRYPTION_KEY: 'a'.repeat(64), INCLUDED_AI_KEY: 'cxma-key', INCLUDED_AI_PROJECT_LIMIT: '1', INCLUDED_AI_TOTAL_LIMIT: '10', INCLUDED_AI_ALERT_EMAIL: 'alerts@example.com', INCLUDED_AI_MODEL: undefined }
  const oldEnv = {}
  const setEnv = (values) => Object.entries(values).forEach(([k, v]) => { if (v === undefined) delete process.env[k]; else process.env[k] = v })
  const { costOf } = require('../utils/aiAllowance')
  let app, Project, AiUsage, AgentRun, runs, token, projectId, turns, sent

  const until = async (check, what) => {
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
  const call = (method, path, body) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${token}`).send(body)
  const settings = (body) => call('put', `/api/projects/${projectId}/ai`, body)
  const status = async () => (await call('get', `/api/ai/status?projectId=${projectId}`)).body.ai
  const chat = () => call('post', '/api/ai/chat', { projectId, messages: [{ role: 'user', content: 'hi' }] })
  const month = new Date().toISOString().slice(0, 7)
  const cost = async (who) => ((await AiUsage.findById(`${month}:${who}`).lean()) || { cost: 0 }).cost
  const spend = (who, usd) => AiUsage.updateOne({ _id: `${month}:${who}` }, { $set: { cost: usd * 1e6 } }, { upsert: true })
  const project = (set) => Project.updateOne({ _id: projectId }, { $set: set })
  // A Claude answer; 100,000 input and 1,000 output tokens on Opus 5.6 cost $0.42.
  const answer = (usage = { input_tokens: 100000, output_tokens: 1000 }) => new Response([
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    for (const k of Object.keys(ENV)) oldEnv[k] = process.env[k]
    setEnv(ENV)
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    AiUsage = require('../models/aiUsage')
    AgentRun = require('../models/agentRun')
    runs = require('../utils/agentRuns')
    await until(() => mongoose.connection.readyState === 1, 'MongoDB')
    await clearDb()
    const user = await withCsrf(request(app).post('/api/users/register')).send({ email: 'owner@example.com', password: 'password123', firstName: 'O', lastName: 'U', company: 'T' })
    token = user.body.accessToken
    projectId = (await call('post', '/api/projects', { userId: user.body.user._id, name: 'P', client: 'C' })).body._id
  })
  beforeEach(async () => {
    setEnv(ENV)
    mailSpy.reset()
    turns = []
    sent = []
    global.fetch = async (_url, o) => {
      sent.push({ key: new Headers(o.headers).get('authorization').replace('Bearer ', ''), body: JSON.parse(o.body) })
      const next = turns.shift()
      return typeof next === 'function' ? next() : next || answer()
    }
    await Promise.all([AiUsage.deleteMany({}), AgentRun.deleteMany({})])
    await project({ isActive: true, subscriptionTier: 'premium', stripeSubscriptionStatus: 'active', ai: { enabled: true, provider: 'openai', useIncluded: true } })
  })
  afterEach(async () => {
    await Promise.all([...runs._internals.active.values()].map((r) => { r.halt('lost'); return r.finished }))
    global.fetch = realFetch
  })
  after(async () => {
    setEnv(oldEnv)
    await clearDb()
    await mongoose.disconnect()
  })

  it('prices every kind of token, on every model a request ran on', () => {
    const none = { input: 0, written: 0, cached: 0, output: 0 }
    assert.strictEqual(costOf([{ ...none, model: 'claude-opus-5-6', input: 1000, written: 1000, cached: 1000, output: 1000 }]), 29200)
    assert.strictEqual(costOf([{ ...none, model: 'claude-opus-5-6', input: 1000 }, { ...none, model: 'claude-opus-4-8', output: 100 }]), 6500)
    assert.strictEqual(costOf([{ ...none, model: 'claude-new', output: 100 }]), 5000, 'an unknown model counts at the highest price')
  })

  it('is only for paid Premium, and only when a project admin chose it', async () => {
    const offered = async (set) => { await project(set); return (await call('get', `/api/projects/${projectId}/ai`)).body.included }
    assert.deepStrictEqual({ ...await offered({}), resetsAt: 0 }, { available: 'yes', on: true, usedPercent: 0, resetsAt: 0 })
    assert.deepStrictEqual(await offered({ stripeSubscriptionStatus: 'trialing' }), { available: 'trial', on: false })
    for (const s of ['past_due', 'canceled', null]) assert.strictEqual((await offered({ stripeSubscriptionStatus: s })).available, 'no', String(s))
    assert.strictEqual((await offered({ stripeSubscriptionStatus: 'active', subscriptionTier: 'standard' })).available, 'no')
    assert.strictEqual((await chat()).status, 501)
    await project({ 'ai.useIncluded': false })
    assert.strictEqual((await settings({ useIncluded: true })).status, 400)
    await project({ subscriptionTier: 'premium' })
    assert.strictEqual((await status()).reason, 'AI_NOT_CONFIGURED', 'never on by itself')
    assert.strictEqual((await settings({ useIncluded: true })).body.included.on, true)
    delete process.env.INCLUDED_AI_KEY
    assert.strictEqual((await offered({})).available, 'no')
    assert.strictEqual((await chat()).status, 501)
    assert.strictEqual(sent.length, 0)
  })

  it('answers with Cxma\'s key, counts the cost and keeps both out of what people see', async () => {
    assert.strictEqual((await chat()).status, 200)
    assert.strictEqual(sent[0].key, 'cxma-key')
    assert.strictEqual(sent[0].body.model, 'claude-opus-5-6')
    assert.strictEqual(await cost(projectId), 420000)
    assert.strictEqual(await cost('all'), 420000)
    const s = await status()
    assert.strictEqual(s.included.usedPercent, 42)
    assert.strictEqual(s.provider, 'claude')
    const seen = JSON.stringify([s, (await call('get', `/api/projects/${projectId}/ai`)).body])
    assert.ok(!/cxma-key|420000|"cost"/.test(seen), seen)
  })

  it('doesn\'t give a paying project another plan for only opening a checkout', async () => {
    const stripePath = require.resolve('stripe')
    const billingPath = require.resolve('../routes/billing')
    const saved = [require.cache[stripePath], require.cache[billingPath], process.env.STRIPE_SECRET_KEY]
    const fake = { customers: { create: async () => ({ id: 'cus_1' }), retrieve: async () => ({ id: 'cus_1' }) }, checkout: { sessions: { create: async () => ({ id: 'cs_1', url: 'https://example.com' }) } } }
    require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: () => fake }
    delete require.cache[billingPath]
    process.env.STRIPE_SECRET_KEY = 'sk_test_x'
    try {
      const express = require('express')
      const billing = express().use(express.json(), require('../routes/billing'))
      const checkout = async (set) => {
        await project({ subscriptionTier: 'basic', stripePriceId: null, ...set })
        const r = await request(billing).post('/create-checkout-session').set('Authorization', `Bearer ${token}`).send({ projectId, priceId: 'price_premium1' })
        assert.strictEqual(r.status, 200, JSON.stringify(r.body))
        return (await Project.findById(projectId).lean()).stripePriceId
      }
      assert.strictEqual(await checkout({ stripeSubscriptionStatus: 'active' }), null)
      assert.strictEqual(await checkout({ stripeSubscriptionStatus: 'trialing' }), null)
      assert.strictEqual(await checkout({ stripeSubscriptionStatus: null }), 'price_premium1', 'a new project still remembers its choice')
    } finally {
      if (saved[0]) require.cache[stripePath] = saved[0]
      else delete require.cache[stripePath]
      if (saved[1]) require.cache[billingPath] = saved[1]
      else delete require.cache[billingPath]
      if (saved[2] === undefined) delete process.env.STRIPE_SECRET_KEY
      else process.env.STRIPE_SECRET_KEY = saved[2]
    }
  })

  it('stops at the project\'s limit instead of using the project\'s own key', async () => {
    await settings({ provider: 'claude', apiKey: 'own-key' })
    await spend(projectId, 1)
    const refused = await chat()
    assert.strictEqual(refused.status, 403)
    assert.strictEqual(refused.body.code, 'AI_ALLOWANCE_USED')
    assert.match(refused.body.error, /starts again on \w+ 1\./)
    assert.strictEqual((await call('post', '/api/agent/chat', { projectId, message: 'hi' })).body.code, 'AI_ALLOWANCE_USED')
    const s = await status()
    assert.deepStrictEqual([s.canChat, s.reason, s.included.usedPercent], [false, 'AI_ALLOWANCE_USED', 100])
    assert.match(s.message, /switch to your own AI key/)
    assert.strictEqual(sent.length, 0)
    await settings({ useIncluded: false })
    assert.strictEqual((await chat()).status, 200)
    assert.strictEqual(sent[0].key, 'own-key')
    assert.strictEqual(await cost(projectId), 1e6, 'the project\'s own key isn\'t counted')
  })

  it('pauses for everyone at the total limit, and at a limit that can\'t be read', async () => {
    await spend('all', 10)
    assert.strictEqual((await chat()).body.code, 'AI_ALLOWANCE_PAUSED')
    await spend('all', 0)
    process.env.INCLUDED_AI_TOTAL_LIMIT = '$100'
    assert.strictEqual((await chat()).body.code, 'AI_ALLOWANCE_PAUSED')
    assert.strictEqual(sent.length, 0)
  })

  it('emails once as each part of the total is used', async () => {
    const alerts = () => mailSpy.all().filter((m) => m.kind === 'ai-spending')
    await spend('all', 4.8)
    await Promise.all([chat(), chat()])
    assert.deepStrictEqual(alerts().map((m) => [m.to, m.percent, m.limit]), [['alerts@example.com', 50, 10]])
    await spend('all', 9.7)
    await spend(projectId, 0)
    await chat()
    assert.deepStrictEqual(alerts().map((m) => m.percent), [50, 100])
  })

  it('stops a long Agent job when the limit is reached', async () => {
    process.env.INCLUDED_AI_PROJECT_LIMIT = '0.4'
    const cut = new Response((await answer().text()).replace('end_turn', 'max_tokens'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    turns = [cut]
    const { run } = (await call('post', '/api/agent/chat', { projectId, message: 'hi' })).body
    const done = await until(async () => { const r = await AgentRun.findById(run.id).lean(); return r.status !== 'running' && r }, 'the run to end')
    assert.strictEqual(done.status, 'failed')
    assert.match(done.message, /used its included AI/)
    assert.strictEqual(sent.length, 1)
  })

  it('stops at once for the person, and still counts the call that was running', async () => {
    let release
    turns = [() => new Promise((r) => { release = () => r(answer()) })]
    const { run } = (await call('post', '/api/agent/chat', { projectId, message: 'hi' })).body
    await until(() => release, 'the call')
    await call('post', `/api/agent/runs/${run.id}/stop`, { projectId })
    await until(async () => (await AgentRun.findById(run.id).lean()).status === 'stopped', 'the run to stop')
    assert.strictEqual(await cost(projectId), 0)
    release()
    await until(async () => await cost(projectId) === 420000, 'the call to be counted')
  })

  it('refuses more calls at once than it can keep track of', async () => {
    const gates = []
    turns = Array.from({ length: 3 }, () => () => new Promise((r) => { gates.push(() => r(answer())) }))
    const waiting = [chat(), chat(), chat()].map((r) => r.then((x) => x))
    await until(() => gates.length === 3, 'three calls')
    assert.match((await chat()).body.error, /still finishing earlier requests/)
    gates.forEach((open) => open())
    assert.deepStrictEqual((await Promise.all(waiting)).map((r) => r.status), [200, 200, 200])
    assert.strictEqual(await cost(projectId), 1260000)
    await spend(projectId, 0)
    assert.strictEqual((await chat()).status, 200)
  })
})
