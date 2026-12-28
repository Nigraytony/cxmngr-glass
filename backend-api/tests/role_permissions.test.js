const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')
const { defaultPermissionsForRole } = require('../utils/defaultProjectRoleTemplates')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// Not about one project, or only about the caller's own account or invitations.
const PERSONAL = /^(OPTIONS \*|\w+ \/?$|GET \/api\/?$|GET \/api\/(health|rbac\/check|plans|stripe\/ping|templates\/presets)$|(GET|POST) \/api\/projects$|GET \/api\/projects\/my-invites$|\w+ \/api\/projects\/(invitations\/|accept-invite)|POST \/api\/projects\/:id\/leave$|\w+ \/api\/users\/|\w+ \/api\/demo\/|POST \/api\/stripe\/webhook)/
// What any member may do besides reading, whatever their role.
const ANY_MEMBER = new Set([
  'POST /api/projects/:id/set-default',
  'POST /api/projects/:id/logs',
  'POST /api/projects/:id/checkout', // offline copy; check-in goes through the normal routes
  'POST /api/projects/:id/checkin',
  'POST /api/projects/:projectId/opr/workshop/checkin',
  'POST /api/projects/:projectId/final-report/pdf',
  'POST /api/projects/:projectId/report-definitions',
  'POST /api/ai/chat',
  'POST /api/ai/suggest-tags',
  'POST /api/assistant/chat',
  'POST /api/assistant/checklist/items',
  'PATCH /api/assistant/checklist/:id/items/:itemId',
  'DELETE /api/assistant/checklist/:id/items/:itemId',
  'POST /api/agent/chat', // each of the Agent's steps is checked: agent_runs.test.js
  'POST /api/agent/runs/:runId/stop',
])

function listRoutes(stack, base = '') {
  const out = []
  for (const layer of stack) {
    if (layer.route) {
      const path = base + (layer.route.path === '/' ? '' : layer.route.path)
      for (const method of Object.keys(layer.route.methods)) out.push([method, path])
    } else if (layer.name === 'router' && layer.handle.stack) {
      let i = 0
      const mount = layer.regexp.source
        .replace('^', '').replace('\\/?(?=\\/|$)', '')
        .replace(/\(\?:\\?\/\(\[\^\/\]\+\?\)\)/g, () => `/:${layer.keys[i++].name}`)
        .replace(/\\\//g, '/')
      out.push(...listRoutes(layer.handle.stack, base + mount))
    }
  }
  return out
}

describe('Role permissions', function () {
  this.timeout(90000)
  let app, Project, User, owner, client, manager, outsider, projectId, otherId
  const oldStripeKey = process.env.STRIPE_SECRET_KEY

  const model = (name) => require(`../models/${name}`)
  const call = (method, path, body, who) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${who.token}`).send(body)
  async function register(email) {
    const r = await withCsrf(request(app).post('/api/users/register')).send({ email, password: 'password123', firstName: 'F', lastName: 'L', company: 'C' })
    return { email, token: r.body.accessToken, id: r.body.user._id }
  }
  const createProject = async (who, name) => (await call('post', '/api/projects', { userId: who.id, name, client: 'C' }, who)).body._id
  const member = (who, role, permissions) => ({ _id: who.id, email: who.email, firstName: 'F', lastName: 'L', role, status: 'active', permissions })
  const setMember = async (who, role, permissions) => {
    await Project.updateOne({ _id: projectId }, { $pull: { team: { email: who.email } } })
    await Project.updateOne({ _id: projectId }, { $push: { team: member(who, role, permissions) } })
  }

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    // Billing routes answer 503 without Stripe, which would hide a missing check. No request leaves: all are refused first.
    process.env.STRIPE_SECRET_KEY = 'sk_test_not_a_key'
    for (const m of ['../index', '../routes/billing']) delete require.cache[require.resolve(m)]
    app = require('../index.js')
    while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 50)) // eslint-disable-line no-await-in-loop
    await clearDb()
    Project = model('project')
    User = model('user')
    owner = await register('owner@example.com')
    client = await register('client@example.com')
    manager = await register('manager@example.com')
    outsider = await register('outsider@example.com')
    projectId = await createProject(owner, 'Ours')
    otherId = await createProject(outsider, 'Theirs')
    await Project.updateMany({}, { $set: { isActive: true, 'addons.oprWorkshop.enabled': true } })
    await setMember(client, 'Client', defaultPermissionsForRole('Client'))
  })
  after(async () => {
    if (oldStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY
    else process.env.STRIPE_SECRET_KEY = oldStripeKey
    delete require.cache[require.resolve('../routes/billing')]
    await clearDb()
    await mongoose.disconnect()
  })

  async function seed() {
    const activity = await model('activity').create({ projectId, name: 'Site visit' })
    const activityId = activity._id
    const [issue, equipment, template, system, task, space, action, item, report] = await Promise.all([
      model('issue').create({ projectId, number: Math.floor(Math.random() * 1e9), title: 'I', type: 'Issue', description: 'd' }),
      model('equipment').create({ projectId, tag: `E${Math.random()}`, title: 'E', type: 'T' }),
      model('template').create({ projectId, tag: `T${Math.random()}`, title: 'T', type: 'T' }),
      model('system').create({ projectId, tag: `S${Math.random()}`, name: 'S' }),
      model('task').create({ projectId, name: 'K' }),
      model('space').create({ project: projectId, title: 'Sp', type: 'Room' }),
      model('action').create({ projectId, activityId, title: 'A' }),
      model('actionItem').create({ projectId, activityId, description: 'A', sequence: 1 }),
      model('reportDefinition').create({ projectId, entity: 'issues', name: `R${Math.random()}`, definition: {} }),
    ])
    return { activities: activityId, issues: issue._id, equipment: equipment._id, templates: template._id, systems: system._id, tasks: task._id, spaces: space._id, actions: action._id, 'action-items': item._id, report: report._id }
  }

  function fill(path, ids) {
    const kind = path.split('/')[2]
    return path.replace(/:(\w+)/g, (_, key) => {
      if (key === 'index') return 0
      if (key === 'memberId') return client.id
      if (key === 'id' && path.includes('report-definitions')) return ids.report
      if (key === 'id' && ids[kind]) return ids[kind]
      return projectId
    })
  }

  // Calls every route of the app on our project; returns those that were not refused.
  async function attack(who, { skip, body, query, refused }) {
    const all = listRoutes(app._router.stack)
    assert(all.length > 280, `only found ${all.length} routes`)
    const routes = all.filter(([m, p]) => !PERSONAL.test(`${m.toUpperCase()} ${p}`) && !(skip && skip(`${m.toUpperCase()} ${p}`)))
    const open = []
    const ids = await seed()
    for (const [method, path] of routes) {
      const payload = {
        title: 'N', name: 'N', description: 'x', type: 'Room', role: 'Client', email: 'new@example.com', permissions: [], message: '',
        entity: 'issues', definition: {}, activityId: String(ids.activities), targetType: 'q', targetKey: 'k', status: 'fail',
        oprItemId: projectId, contextType: 'equipment', contextId: String(ids.equipment), categoryId: projectId, prompt: 'p', completed: true,
        templateId: String(ids.templates), entityType: 'issue', priceId: 'price_1', paymentMethodId: 'pm_1', code: 'promo_1', promotionCode: 'promo_1',
        ...(path.startsWith('/api/activities') ? { status: 'draft' } : {}), ...body,
      }
      // eslint-disable-next-line no-await-in-loop
      const r = await call(method, `${fill(path, ids)}?${query}&activityId=${ids.activities}`, payload, who)
      if (!refused.includes(r.status)) open.push(`${method.toUpperCase()} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`)
    }
    return open
  }

  it('gives nothing to someone outside the project', async () => {
    const body = { projectId, project: projectId }
    // These look the request over before the person; they were checked by hand.
    const skip = (r) => ['PATCH /api/assistant/checklist/:id/items/:itemId', 'DELETE /api/assistant/checklist/:id/items/:itemId'].includes(r)
    const open = await attack(outsider, { skip, body, query: `projectId=${projectId}&project=${projectId}`, refused: [401, 403, 404] })
    assert.deepStrictEqual(open, [])
  })

  it('gives nothing to someone invited, even as admin, until they accept', async () => {
    const invited = await register('invited@example.com')
    await setMember(invited, 'admin')
    await Project.updateOne({ _id: projectId, 'team.email': invited.email }, { $set: { 'team.$.status': 'invited' } })
    const skip = (r) => ['PATCH /api/assistant/checklist/:id/items/:itemId', 'DELETE /api/assistant/checklist/:id/items/:itemId'].includes(r)
    const open = await attack(invited, { skip, body: { projectId, project: projectId }, query: `projectId=${projectId}&project=${projectId}`, refused: [401, 403, 404] })
    assert.deepStrictEqual(open, [])
  })

  it('can\'t be fooled by naming your own project next to someone else\'s', async () => {
    // Billing reads the project from the body alone, so here it is their own.
    const usesBodyOnly = (r) => /^POST \/api\/stripe\/(portal-session|create-checkout-session)$/.test(r)
    for (const body of [{ projectId: otherId, project: otherId }, { projectId: otherId }, { project: otherId }]) {
      // eslint-disable-next-line no-await-in-loop
      const open = await attack(outsider, { skip: usesBodyOnly, body, query: `projectId=${projectId}`, refused: [400, 401, 403, 404] })
      assert.deepStrictEqual(open, [])
    }
    const open = await attack(outsider, { body: { projectId }, query: `projectId=${otherId}&project=${projectId}`, refused: [400, 401, 403, 404] })
    assert.deepStrictEqual(open, [])
  })

  it('lets a read-only member change nothing', async () => {
    const skip = (r) => r.startsWith('GET ') || ANY_MEMBER.has(r)
    const open = await attack(client, { skip, body: { projectId, project: projectId }, query: `projectId=${projectId}`, refused: [401, 403, 404] })
    assert.deepStrictEqual(open, [])
  })

  it('still lets a read-only member read, and an editor edit', async () => {
    const ids = await seed()
    for (const path of [`/api/issues?projectId=${projectId}`, `/api/issues/${ids.issues}`, `/api/equipment/${ids.equipment}`, `/api/spaces?projectId=${projectId}`, `/api/tasks/${ids.tasks}`]) {
      // eslint-disable-next-line no-await-in-loop
      assert.strictEqual((await call('get', path, undefined, client)).status, 200, path)
    }
    await setMember(manager, 'Engineer', ['tasks.update'])
    assert.strictEqual((await call('patch', `/api/tasks/${ids.tasks}`, { name: 'New', projectId }, manager)).status, 200)
    assert.strictEqual((await call('delete', `/api/tasks/${ids.tasks}`, {}, manager)).status, 403)
  })

  it('profile updates can\'t set a role or create an administrator', async () => {
    const forged = { _id: String(new mongoose.Types.ObjectId()), email: 'made-up@example.com', role: 'globaladmin', firstName: 'a', lastName: 'b', password: 'x', contact: { company: 'c' } }
    const r = await call('put', `/api/users/update/${outsider.id}`, { firstName: 'New', role: 'globaladmin', isNew: true, $isNew: true, _doc: forged, tokenVersion: 9, stripeCustomerId: 'cus_x' }, outsider)
    assert.strictEqual(r.status, 200)
    assert.strictEqual(await User.countDocuments({ role: 'globaladmin' }), 0)
    assert.strictEqual(await User.countDocuments({ email: forged.email }), 0)
    const saved = await User.findById(outsider.id).lean()
    assert.deepStrictEqual([saved.firstName, saved.role, saved.tokenVersion, saved.stripeCustomerId], ['New', 'user', 0, null])
  })

  it('team managers can\'t hand out more than they have', async () => {
    await setMember(manager, 'Coordinator', ['projects.users.manage', 'projects.roles.manage', 'tasks.read'])
    const permissions = (who, body, as = manager) => call('put', `/api/projects/${projectId}/team/${who.id}/permissions`, body, as)
    assert.strictEqual((await permissions(manager, { permissions: ['projects.delete'] })).status, 403)
    assert.strictEqual((await permissions(manager, { permissions: [], role: 'CxA' })).status, 403)
    assert.strictEqual((await permissions(owner, { permissions: [] })).status, 403)
    assert.strictEqual((await permissions(client, { permissions: ['tasks.read'] })).status, 200)
    assert.strictEqual((await call('delete', `/api/projects/${projectId}/team/${owner.id}`, {}, manager)).status, 403)
    assert.strictEqual((await call('post', `/api/projects/${projectId}/roles`, { name: 'Boss', permissions: ['projects.delete'] }, manager)).status, 403)
    const add = (role, as) => call('post', '/api/projects/addUser', { projectId, email: `${role}@new.example.com`, role }, as)
    assert.strictEqual((await add('admin', manager)).status, 403)
    assert.strictEqual((await permissions(client, { permissions: defaultPermissionsForRole('Client'), role: 'Client' }, owner)).status, 200)
  })

  it('keeps checklist answers to the responsible role, and that role to admins', async () => {
    for (const [kind, name] of [['equipment', 'equipment'], ['systems', 'system']]) {
      const checklists = [{ number: 1, title: 'Install', responsible: 'TAB', questions: [{ number: 1, question_text: 'Q', answer: null }] }]
      // eslint-disable-next-line no-await-in-loop
      const doc = await model(name).create({ projectId, tag: `C${Math.random()}`, title: 'E', name: 'S', type: 'T', checklists })
      // eslint-disable-next-line no-await-in-loop
      await setMember(manager, 'Contractor', [`${kind}.checklists.update`])
      const save = (change, question, who) => call('patch', `/api/${kind}/${doc._id}`, { checklists: [{ ...checklists[0], ...change, questions: [{ ...checklists[0].questions[0], ...question }] }] }, who)
      // eslint-disable-next-line no-await-in-loop
      const statuses = [await save({}, { answer: 'yes' }, manager), await save({ responsible: 'Contractor' }, {}, manager), await save({ notes: 'n' }, {}, manager), await save({ responsible: 'Contractor' }, {}, owner), await save({ responsible: 'Contractor' }, { answer: 'yes' }, manager)]
      assert.deepStrictEqual(statuses.map((r) => r.status), [403, 403, 200, 200, 200], kind)
    }
  })

  it('lets people manage the reports they saved, and editors all of them', async () => {
    const base = `/api/projects/${projectId}/report-definitions`
    const mine = (await call('post', base, { entity: 'issues', name: 'Mine', definition: {} }, client)).body._id
    const theirs = (await call('post', base, { entity: 'issues', name: 'Theirs', definition: {} }, owner)).body._id
    assert.strictEqual((await call('patch', `${base}/${theirs}`, { name: 'X' }, client)).status, 403)
    assert.strictEqual((await call('delete', `${base}/${theirs}`, {}, client)).status, 403)
    assert.strictEqual((await call('patch', `${base}/${mine}`, { name: 'Y' }, client)).status, 200)
    assert.strictEqual((await call('delete', `${base}/${mine}`, {}, owner)).status, 200)
  })
})
