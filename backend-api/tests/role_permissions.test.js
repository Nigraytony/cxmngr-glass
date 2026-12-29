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
  'POST /api/agent/chat', // each of the Agent's steps is checked: agent_runs.test.js
  'POST /api/agent/runs/:runId/stop', // their own jobs, and their own chat
  'DELETE /api/agent/history',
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
    // These two look for the checklist first; tested below.
    const skip = (r) => r.startsWith('GET ') || ANY_MEMBER.has(r) || /^(PATCH|DELETE) \/api\/assistant\/checklist\//.test(r)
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

  it('the shared setup checklist is read by all and changed by those who run the project', async () => {
    const list = await model('assistantChecklist').create({ projectId, projectType: 'x', templateKey: 'custom', items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] })
    const change = async (who) => {
      const out = []
      for (const [m, path, body] of [['patch', `/${list._id}/items/a`, { completed: true }], ['post', `/items?projectId=${projectId}`, { title: 'C' }], ['delete', `/${list._id}/items/b`]]) {
        // eslint-disable-next-line no-await-in-loop
        out.push((await call(m, `/api/assistant/checklist${path}`, body, who)).status)
      }
      return out
    }
    await setMember(client, 'Client', defaultPermissionsForRole('Client'))
    assert.strictEqual((await call('get', `/api/assistant/setup-status?projectId=${projectId}`, undefined, client)).status, 200)
    assert.deepStrictEqual([await change(outsider), await change(client)], [[403, 403, 403], [403, 403, 403]])
    await setMember(manager, 'Engineer', ['projects.update'])
    assert.deepStrictEqual(await change(manager), [200, 201, 200])
    assert.deepStrictEqual(await change(owner), [200, 201, 200])
    await model('assistantChecklist').deleteMany({ projectId })
  })

  it('a role\'s changes reach the people on it and keep their own exceptions', async () => {
    const role = (await call('post', `/api/projects/${projectId}/roles`, { name: 'Balancer', permissions: ['issues.read', 'tasks.read'] }, owner)).body.roleTemplate
    await setMember(client, 'balancer', ['issues.read', 'tasks.read', 'spaces.update'])
    await setMember(manager, 'Engineer', ['tasks.read'])
    const url = `/api/projects/${projectId}/roles/${role._id}`
    const saved = await call('put', url, { permissions: ['issues.read', 'issues.update'] }, owner)
    assert.strictEqual(saved.status, 200)
    assert.deepStrictEqual(saved.body.members.map((m) => m.email), [client.email])
    const has = async (who) => [...(await Project.findById(projectId).lean()).team.find((t) => t.email === who.email).permissions].sort()
    assert.deepStrictEqual(await has(client), ['issues.read', 'issues.update', 'spaces.update'])
    assert.deepStrictEqual(await has(manager), ['tasks.read'])
    // Renaming alone, or saving without a change, touches nobody
    assert.deepStrictEqual((await call('put', url, { name: 'Balancer', description: 'd' }, owner)).body.members, [])
    assert.deepStrictEqual((await call('put', url, { permissions: ['issues.read', 'issues.update'] }, owner)).body.members, [])
    // Someone who may edit roles still can't pass on more than they have
    await setMember(manager, 'Balancer', ['projects.roles.manage'])
    assert.strictEqual((await call('put', url, { permissions: ['issues.read', 'issues.delete'] }, manager)).status, 403)
    assert.deepStrictEqual(await has(manager), ['projects.roles.manage'])
    await setMember(client, 'Client', defaultPermissionsForRole('Client'))
  })

  it('stored attachments open for the project team only', async () => {
    const fs = require('fs'); const path = require('path')
    const ids = await seed()
    const mine = {}
    const dirs = []
    try {
      for (const kind of ['issues', 'activities', 'equipment', 'spaces', 'templates']) {
        const dir = path.join(__dirname, '..', 'uploads', kind, String(ids[kind]))
        fs.mkdirSync(dir, { recursive: true })
        dirs.push(dir)
        fs.writeFileSync(path.join(dir, '1-a.pdf'), `file of ${kind}`)
        mine[kind] = `/uploads/${kind}/${ids[kind]}/1-a.pdf`
      }
      const open = async (url, who) => (await (who ? request(app).get(url).set('Authorization', `Bearer ${who.token}`) : request(app).get(url)))
      for (const [kind, url] of Object.entries(mine)) {
        /* eslint-disable no-await-in-loop */
        assert.strictEqual((await open(url)).status, 401, kind)
        assert.strictEqual((await open(url, outsider)).status, 404, kind)
        const r = await open(url, client)
        assert.deepStrictEqual([r.status, String(r.body), r.headers['content-type'], r.headers['cache-control']], [200, `file of ${kind}`, 'application/pdf', 'private, no-store'], kind)
        /* eslint-enable no-await-in-loop */
      }
      for (const url of [`/uploads/issues/${ids.issues}/none.pdf`, `/uploads/issues/${ids.issues}/..%2F..%2F..%2Findex.js`, `/uploads/issues/${ids.issues}`, `/uploads/constructor/${ids.issues}/1-a.pdf`, '/uploads/issues/x/1-a.pdf']) {
        assert.strictEqual((await open(url, owner)).status, 404, url) // eslint-disable-line no-await-in-loop
      }
      // Removing an attachment that points at another record's file leaves that file
      await model('issue').updateOne({ _id: ids.issues }, { $set: { attachments: [{ url: `http://x/uploads/issues/${ids.issues}/1-a.pdf` }] } })
      const other = await model('issue').create({ projectId, number: Math.floor(Math.random() * 1e9), title: 'I', type: 'Issue', description: 'd', attachments: [{ url: `http://x${mine.issues}` }] })
      assert.strictEqual((await call('delete', `/api/issues/${other._id}/attachments/0`, { projectId }, owner)).status, 200)
      assert.strictEqual((await open(mine.issues, client)).status, 200)
      assert.strictEqual((await call('delete', `/api/issues/${ids.issues}/attachments/0`, { projectId }, owner)).status, 200)
      assert.strictEqual((await open(mine.issues, client)).status, 404)
    } finally {
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) // the folders made above
    }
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

  it('lets every role answer the checklists it is responsible for, and nothing else', async () => {
    const roles = require('../config/standardTeamRoles').map((r) => (typeof r === 'string' ? r : r.name || r.value)).filter((r) => r !== 'CxA')
    assert(roles.includes('Mechanical Contractor') && roles.length > 8, String(roles))
    const section = (number, responsible) => ({ number, title: `Section ${number}`, responsible, questions: [{ number: 1, question_text: 'Installed?', answer: null, cx_answer: 'Verify' }] })
    const save = (kind, doc, checklists, extra = {}) => call('patch', `/api/${kind}/${doc._id}`, { ...extra, checklists }, manager)
    for (const [kind, name] of [['equipment', 'equipment'], ['systems', 'system']]) {
      for (const role of roles) {
        /* eslint-disable no-await-in-loop */
        const other = roles.find((r) => r !== role)
        const stored = [section(1, role), section(2, other), section(3, '')]
        const doc = await model(name).create({ projectId, tag: `R${Math.random()}`, title: 'E', name: 'S', type: 'T', checklists: stored })
        const read = async () => (await model(name).findById(doc._id).lean())
        // As the page sends it: every section, with the answered one changed.
        const answered = (i, answer = 'yes') => stored.map((s, n) => ({ ...s, status: 'not started', notes: '', is_complete: false, questions: s.questions.map((q) => (n === i ? { ...q, answer, notes: 'Done', answered_by: 'Someone Else' } : { ...q, notes: null })) }))
        await setMember(manager, role, defaultPermissionsForRole(role))

        const ok = await save(kind, doc, answered(0))
        assert.strictEqual(ok.status, 200, `${kind} ${role}: ${JSON.stringify(ok.body)}`)
        let [mine, theirs] = (await read()).checklists
        assert.deepStrictEqual([mine.questions[0].answer, mine.questions[0].notes, mine.questions[0].answered_by, mine.questions[0].is_complete], ['yes', 'Done', 'F L', true])
        assert.deepStrictEqual(theirs, stored[1])

        // A page opened before that answer still has the old copy of it.
        await model(name).updateOne({ _id: doc._id }, { $set: { 'checklists.1.questions.0.answer': 'no' } })
        assert.strictEqual((await save(kind, doc, answered(0, 'na'))).status, 200)
        ;[mine, theirs] = (await read()).checklists
        assert.deepStrictEqual([mine.questions[0].answer, theirs.questions[0].answer], ['na', 'no'])

        const before = (await read()).checklists
        const change = (edit) => { const c = JSON.parse(JSON.stringify(before)); edit(c); return c }
        for (const [what, body, extra] of [
          ['another role\'s section', change((c) => { c[1].questions[0].answer = 'yes' })],
          ['a section nobody is named for', change((c) => { c[2].questions[0].answer = 'yes'; c[1].questions[0].answer = 'yes' })],
          ['the question text', change((c) => { c[0].questions[0].question_text = 'Other' })],
          ['an unknown answer', change((c) => { c[0].questions[0].answer = 'maybe' })],
          ['who is responsible', change((c) => { c[0].responsible = other })],
          ['adding a section', [...before, section(4, role)]],
          ['removing a section', before.slice(0, 1)],
          ['another field', change((c) => { c[0].questions[0].answer = 'no' }), { type: 'X' }],
          ['tests', change((c) => { c[0].questions[0].answer = 'no' }), { functionalTests: [] }],
        ]) assert.strictEqual((await save(kind, doc, body, extra)).status, 403, `${kind} ${role}: ${what}`)
        assert.deepStrictEqual((await read()).checklists, before)
        // The CxA's response and other sections are never taken from them.
        await save(kind, doc, change((c) => { c[0].questions[0].cx_answer = 'Accepted'; c[0].questions[0].answer = 'yes'; c[2].questions[0].answer = 'yes' }))
        const after = (await read()).checklists
        assert.deepStrictEqual([after[0].questions[0].answer, after[0].questions[0].cx_answer, after[2].questions[0].answer], ['yes', 'Verify', null])
        /* eslint-enable no-await-in-loop */
      }
    }
    // Someone who was invited but hasn't joined has no role yet.
    const doc = await model('equipment').create({ projectId, tag: 'INV', title: 'E', type: 'T', checklists: [section(1, 'Engineer')] })
    await setMember(manager, 'Engineer', [])
    await Project.updateOne({ _id: projectId, 'team.email': manager.email }, { $set: { 'team.$.status': 'invited' } })
    assert.strictEqual((await save('equipment', doc, [{ ...section(1, 'Engineer'), notes: 'n' }])).status, 403)
  })

  it('lets everyone on the team comment on what they can see, and nothing else', async () => {
    const roles = require('../config/standardTeamRoles')
    for (const [kind, name, title, extra] of [['issues', 'issue', 'title', { number: 9001, type: 'Issue', description: 'd' }], ['activities', 'activity', 'name', { status: 'published' }]]) {
      /* eslint-disable no-await-in-loop */
      const doc = await model(name).create({ projectId, [title]: 'Original', ...extra })
      const url = `/api/${kind}/${doc._id}`
      const comments = async () => (await model(name).findById(doc._id).lean()).comments
      const send = async (who, body) => (await call('patch', url, body, who)).status
      await send(owner, { comments: [{ text: 'From the CxA' }] })
      for (const role of roles) {
        await setMember(manager, role, defaultPermissionsForRole(role))
        assert.strictEqual(await send(manager, { projectId, comments: [{ text: `From ${role}` }], __v: 0 }), 200, `${kind} ${role}`)
      }
      assert.deepStrictEqual((await comments()).map((c) => c.text), ['From the CxA', ...roles.map((r) => `From ${r}`)])

      await setMember(manager, 'Mechanical Contractor', defaultPermissionsForRole('Mechanical Contractor'))
      const [theirs, mine, other] = await comments()
      assert.strictEqual(await send(manager, { comments: [{ _id: mine._id, text: 'Edited' }] }), 200)
      assert.strictEqual(await send(manager, { comments: [{ _id: other._id, removed: true }] }), 200)
      assert.strictEqual(await send(manager, { comments: [{ _id: theirs._id, text: 'Forged' }] }), 403)
      assert.strictEqual(await send(manager, { comments: [{ _id: theirs._id, removed: true }] }), 403)
      for (const more of [{ [title]: 'Changed' }, { status: kind === 'issues' ? 'Closed' : 'completed' }, { $set: { [title]: 'Changed' } }]) {
        assert.strictEqual(await send(manager, { comments: [{ text: 'x' }], ...more }), 403, `${kind} ${JSON.stringify(more)}`)
      }
      assert.strictEqual(await send(outsider, { comments: [{ text: 'x' }] }), 403)
      await setMember(manager, 'Coordinator', ['tasks.read'])
      assert.strictEqual(await send(manager, { comments: [{ text: 'x' }] }), 403, 'cannot open the record')
      await setMember(manager, 'Client', defaultPermissionsForRole('Client'))
      await Project.updateOne({ _id: projectId, 'team.email': manager.email }, { $set: { 'team.$.status': 'invited' } })
      assert.strictEqual(await send(manager, { comments: [{ text: 'x' }] }), 403, 'has not joined')

      const saved = await model(name).findById(doc._id).lean()
      assert.deepStrictEqual([saved[title], saved.comments.length, saved.comments[0].text, saved.comments[1].text], ['Original', roles.length, 'From the CxA', 'Edited'])
      assert.strictEqual(await send(owner, { comments: [{ _id: mine._id, removed: true }] }), 200)
      /* eslint-enable no-await-in-loop */
    }
    // A draft is only for its author and the project's admins.
    const draft = await model('activity').create({ projectId, name: 'Draft', status: 'draft' })
    assert.strictEqual((await call('patch', `/api/activities/${draft._id}`, { comments: [{ text: 'x' }] }, client)).status, 404)
  })

  it('lets everyone on the team view all documents, and add or change none', async () => {
    const roles = require('../config/standardTeamRoles')
    const docs = `/api/projects/${projectId}/docs`
    const folder = (await call('post', `${docs}/folders`, { parentId: null, name: 'Drawings' }, owner)).body.folder
    const file = await model('docFile').create({ orgId: projectId, projectId, folderId: folder.id, originalName: 'M-101.pdf', contentType: 'application/pdf', sizeBytes: 10, status: 'ready', blobName: 'b', createdBy: owner.id, updatedBy: owner.id })
    // Links to stored files are signed here; nothing is sent.
    const settings = {
      DOCS_BLOB_CONTAINER: 'test',
      AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=test;AccountKey=${Buffer.from('test').toString('base64')};EndpointSuffix=core.windows.net`,
    }
    const before = Object.keys(settings).map((k) => [k, process.env[k]])
    Object.assign(process.env, settings)
    const status = async (method, path, who, body) => (await call(method, `${docs}${path}`, body, who)).status
    const views = ['/folders/tree', `/files?folderId=${folder.id}`, '/files?q=m-101', `/files/${file._id}/download-url`, `/files/${file._id}/preview-url`]
    const changes = [
      ['post', '/folders', { name: 'x' }], ['patch', `/folders/${folder.id}`, { name: 'x' }], ['delete', `/folders/${folder.id}`],
      ['post', '/files/request-upload', { folderId: folder.id, filename: 'a.pdf', contentType: 'application/pdf', sizeBytes: 1 }],
      ['post', `/files/${file._id}/complete`, {}], ['patch', `/files/${file._id}`, { filename: 'x.pdf' }], ['delete', `/files/${file._id}`],
    ]
    try {
      /* eslint-disable no-await-in-loop */
      for (const role of roles) {
        // Also people whose entry lists no permissions at all.
        for (const permissions of [defaultPermissionsForRole(role), []]) {
          await setMember(manager, role, permissions)
          for (const path of views) assert.strictEqual(await status('get', path, manager), 200, `${role} ${path}`)
        }
        if (role.toLowerCase() === 'cxa') continue
        for (const [method, path, body] of changes) assert.strictEqual(await status(method, path, manager, body), 403, `${role} ${method} ${path}`)
      }
      await Project.updateOne({ _id: projectId, 'team.email': manager.email }, { $set: { 'team.$.status': 'invited' } })
      for (const path of views) {
        assert.strictEqual(await status('get', path, manager), 403, `invited ${path}`)
        assert.strictEqual(await status('get', path, outsider), 403, `outsider ${path}`)
      }
      /* eslint-enable no-await-in-loop */
    } finally {
      for (const [k, v] of before) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  describe('photos', () => {
    const png = Buffer.from('iVBORw0KGgo=', 'base64')
    const checklists = (responsible) => [{ number: 1, title: 'S', responsible, questions: [{ number: 1, question_text: 'Q', answer: null }] }]
    const role = 'Mechanical Contractor'
    const base = defaultPermissionsForRole(role)

    it('of equipment can be added by whoever answers a checklist on it, who may change only their own', async () => {
      const make = (responsible) => model('equipment').create({ projectId, tag: `P${Math.random()}`, title: 'E', type: 'T', checklists: checklists(responsible) })
      const doc = await make(role)
      const url = `/api/equipment/${doc._id}/photos`
      const add = (who, path = url, files = 1) => {
        const r = withCsrf(request(app).post(path)).set('Authorization', `Bearer ${who.token}`)
        for (let i = 0; i < files; i++) r.attach('photos', png, { filename: `${i}.png`, contentType: 'image/png' })
        return r
      }
      const stored = async () => (await model('equipment').findById(doc._id).lean())
      await setMember(manager, role, base)

      assert.strictEqual((await add(owner)).status, 200)
      const { __v } = await stored()
      const mineAdded = await add(manager)
      assert.strictEqual(mineAdded.status, 200)
      assert.strictEqual(mineAdded.body.photos.length, 2)
      const [theirs, mine] = (await stored()).photos
      assert.strictEqual(String(mine.uploadedBy), manager.id)

      assert.strictEqual((await call('patch', `${url}/1`, { caption: 'Mine' }, manager)).status, 200)
      assert.strictEqual((await call('patch', `${url}/0`, { caption: 'Forged' }, manager)).status, 403)
      assert.strictEqual((await call('delete', `${url}/0`, {}, manager)).status, 403)
      assert.strictEqual((await call('delete', `${url}/1?photoId=${theirs._id}`, {}, manager)).status, 403)
      assert.strictEqual((await stored()).__v, __v, 'a photo must not make open pages out of date')
      assert.deepStrictEqual((await stored()).photos.map((p) => p.caption), ['', 'Mine'])

      // The id decides, even when the position is out of date.
      assert.strictEqual((await call('delete', `${url}/0?photoId=${mine._id}`, {}, manager)).status, 200)
      assert.strictEqual((await call('delete', `${url}/0?photoId=${mine._id}`, {}, owner)).status, 404)
      assert.deepStrictEqual((await stored()).photos.map((p) => String(p._id)), [String(theirs._id)])

      // Together, uploads that arrive at once keep to the limit.
      const results = await Promise.all([add(manager, url, 8), add(manager, url, 8)])
      assert.deepStrictEqual(results.map((r) => r.status).sort(), [200, 400])
      assert.strictEqual((await stored()).photos.length, 9)

      const other = await make('Electrical Contractor')
      assert.strictEqual((await add(manager, `/api/equipment/${other._id}/photos`)).status, 403)
      assert.strictEqual((await add(outsider)).status, 403)
      await setMember(manager, 'TAB Contractor', ['equipment.read'])
      assert.strictEqual((await add(manager)).status, 403)
      await setMember(manager, 'TAB Contractor', ['equipment.read', 'equipment.update'])
      assert.strictEqual((await call('delete', `${url}/0`, {}, manager)).status, 200)
    })

    it('of a system follow the same rule, and open nothing else in Documents', async () => {
      const settings = {
        DOCS_BLOB_CONTAINER: 'test',
        AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=test;AccountKey=${Buffer.from('test').toString('base64')};EndpointSuffix=core.windows.net`,
      }
      const before = Object.keys(settings).map((k) => [k, process.env[k]])
      Object.assign(process.env, settings)
      const realFetch = global.fetch
      const docs = `/api/projects/${projectId}/docs`
      const [mine, other] = await Promise.all([role, 'Electrical Contractor'].map((r) => model('system').create({ projectId, tag: `Y${Math.random()}`, name: 'S', type: 'T', checklists: checklists(r) })))
      const folder = (parentId, name, who = manager) => call('post', `${docs}/folders`, { parentId, name }, who)
      const upload = (folderId, who = manager) => call('post', `${docs}/files/request-upload`, { folderId, filename: 'a.png', contentType: 'image/png', sizeBytes: 5 }, who)
      const file = (createdBy, folderId) => model('docFile').create({ orgId: projectId, projectId, folderId, originalName: `${Math.random()}.png`, contentType: 'image/png', sizeBytes: 5, status: 'ready', blobName: 'b', createdBy, updatedBy: createdBy })
      const remove = async (f, who = manager) => (await call('delete', `${docs}/files/${f._id}`, {}, who)).status
      try {
        await model('system').updateMany({ projectId }, { $set: { 'checklists.$[].responsible': 'Engineer' } }) // earlier tests' systems too
        await setMember(manager, role, base)
        await setMember(manager, role, ['systems.read'])
        assert.strictEqual((await folder(null, 'Photos')).status, 403, 'may add photos to nothing')
        await model('system').updateOne({ _id: mine._id }, { $set: { 'checklists.0.responsible': role } })

        const photos = (await folder(null, 'Photos')).body.folder
        const systems = (await folder(photos.id, 'System')).body.folder
        const leaf = (await folder(systems.id, String(mine._id))).body.folder
        assert.strictEqual(leaf.path, `Photos/System/${mine._id}`)
        for (const [parent, name] of [[systems.id, String(other._id)], [systems.id, 'Other'], [leaf.id, 'Sub'], [photos.id, 'Equipment'], [null, 'Drawings'], [null, 'System']]) {
          assert.strictEqual((await folder(parent, name)).status, 403, name)
        }
        const theirLeaf = (await folder(systems.id, String(other._id), owner)).body.folder

        const asked = await upload(leaf.id)
        assert.strictEqual(asked.status, 201, JSON.stringify(asked.body))
        for (const id of [theirLeaf.id, systems.id, photos.id]) assert.strictEqual((await upload(id)).status, 403)
        assert.strictEqual((await upload(leaf.id, outsider)).status, 403)

        const [ownFile, ownersFile, elsewhere] = [await file(manager.id, leaf.id), await file(owner.id, leaf.id), await file(manager.id, theirLeaf.id)]
        const listed = (await call('get', `${docs}/files?folderId=${leaf.id}`, undefined, manager)).body.files
        assert.deepStrictEqual(listed.map((f) => f.createdBy).sort(), [manager.id, owner.id].sort())
        assert.strictEqual((await call('patch', `${docs}/files/${ownFile._id}`, { filename: 'x.png' }, manager)).status, 403)
        assert.strictEqual((await call('post', `${docs}/files/${ownersFile._id}/complete`, {}, manager)).status, 403)
        assert.strictEqual((await call('post', `${docs}/files/${ownFile._id}/complete`, {}, manager)).status, 200)
        // Nothing may reach real storage from here on.
        global.fetch = async () => ({ ok: true, status: 202, headers: new Map(), text: async () => '' })
        assert.deepStrictEqual([await remove(ownersFile), await remove(elsewhere), await remove(ownFile)], [403, 403, 200])
        await setMember(manager, 'TAB Contractor', ['systems.read', 'systems.update'])
        assert.strictEqual(await remove(ownersFile), 200)
      } finally {
        global.fetch = realFetch
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
      }
    })

    it('of issues and activities can be added by everyone on the team who can open them', async () => {
      const settings = {
        DOCS_BLOB_CONTAINER: 'test',
        AZURE_STORAGE_CONNECTION_STRING: `DefaultEndpointsProtocol=https;AccountName=test;AccountKey=${Buffer.from('test').toString('base64')};EndpointSuffix=core.windows.net`,
      }
      const before = Object.keys(settings).map((k) => [k, process.env[k]])
      Object.assign(process.env, settings)
      const realFetch = global.fetch
      const docs = `/api/projects/${projectId}/docs`
      const folder = (parentId, name, who = manager) => call('post', `${docs}/folders`, { parentId, name }, who)
      const upload = async (folderId, who = manager) => (await call('post', `${docs}/files/request-upload`, { folderId, filename: `${Math.random()}.png`, contentType: 'image/png', sizeBytes: 5 }, who)).status
      const file = (createdBy, folderId) => model('docFile').create({ orgId: projectId, projectId, folderId, originalName: `${Math.random()}.png`, contentType: 'image/png', sizeBytes: 5, status: 'ready', blobName: 'b', createdBy, updatedBy: createdBy })
      const remove = async (f, who = manager) => (await call('delete', `${docs}/files/${f._id}`, {}, who)).status
      const roles = require('../config/standardTeamRoles')
      try {
        /* eslint-disable no-await-in-loop */
        global.fetch = async () => ({ ok: true, status: 202, headers: new Map(), text: async () => '' })
        await model('docFolder').deleteMany({ projectId, path: /^Photos/ })
        await setMember(manager, role, base)
        const photos = (await folder(null, 'Photos')).body.folder
        for (const [type, kind, name, extra, shut] of [
          ['Issue', 'issues', 'issue', { number: 9100, title: 'I', type: 'Issue', description: 'd' }, 'Closed'],
          ['Activity', 'activities', 'activity', { name: 'A', status: 'published' }, 'draft'],
        ]) {
          const doc = await model(name).create({ projectId, ...extra })
          const foreign = await model(name).create({ ...extra, projectId: otherId })
          await setMember(manager, role, ['systems.read'])
          assert.strictEqual((await folder(photos.id, type)).status, 403, `${type} cannot be opened`)
          await setMember(manager, role, base)
          const parent = (await folder(photos.id, type)).body.folder
          const leaf = (await folder(parent.id, String(doc._id))).body.folder
          assert.strictEqual(leaf.path, `Photos/${type}/${doc._id}`)
          for (const bad of [String(foreign._id), projectId, 'Other']) assert.strictEqual((await folder(parent.id, bad)).status, 403, `${type} ${bad}`)
          assert.strictEqual((await folder(leaf.id, 'Sub')).status, 403)
          assert.strictEqual(await upload(parent.id), 403)
          for (const r of roles) {
            await setMember(manager, r, defaultPermissionsForRole(r))
            assert.strictEqual(await upload(leaf.id), 201, `${type} ${r}`)
          }

          await setMember(manager, role, base)
          assert.strictEqual(await upload(leaf.id, outsider), 403)
          const [mine, theirs, kept] = [await file(manager.id, leaf.id), await file(owner.id, leaf.id), await file(manager.id, leaf.id)]
          assert.deepStrictEqual([await remove(theirs), await remove(mine)], [403, 200], type)

          // A closed issue is settled, and a draft activity is only for its author and the project's admins.
          await model(name).updateOne({ _id: doc._id }, { $set: { status: shut } })
          assert.deepStrictEqual([await upload(leaf.id), await remove(kept)], [403, 403], `${type} ${shut}`)
          if (type === 'Activity') {
            await model(name).updateOne({ _id: doc._id }, { $set: { createdBy: manager.id } })
            assert.strictEqual(await upload(leaf.id), 201, 'their own draft')
          }
          await setMember(manager, role, [`${kind}.read`, `${kind}.update`])
          assert.strictEqual(await remove(theirs), 200)

          await model(name).updateOne({ _id: doc._id }, { $set: extra.status ? { status: extra.status } : { status: 'Open' } })
          await setMember(manager, role, ['systems.read'])
          assert.strictEqual(await upload(leaf.id), 403, 'cannot open the record')
          await setMember(manager, role, base)
          await Project.updateOne({ _id: projectId, 'team.email': manager.email }, { $set: { 'team.$.status': 'invited' } })
          assert.strictEqual(await upload(leaf.id), 403, 'has not joined')
        }
        /* eslint-enable no-await-in-loop */
      } finally {
        global.fetch = realFetch
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
      }
    })
  })

  it('tells people their role on each project team', async () => {
    await setMember(manager, 'Mechanical Contractor', [])
    await User.updateOne({ _id: manager.id }, { $set: { projects: [{ _id: projectId, role: 'user', default: true }] } })
    const login = await withCsrf(request(app).post('/api/users/login')).send({ email: manager.email, password: 'password123' })
    const me = await call('get', '/api/users/me', undefined, manager)
    for (const r of [login, me]) assert.deepStrictEqual(r.body.user.projects.map((p) => [p.role, p.teamRole]), [['user', 'Mechanical Contractor']])
    await Project.updateOne({ _id: projectId, 'team.email': manager.email }, { $set: { 'team.$.status': 'invited' } })
    assert.strictEqual((await call('get', '/api/users/me', undefined, manager)).body.user.projects[0].teamRole, undefined)
  })

  it('clears an issue\'s link to a record when it is sent as null', async () => {
    const link = new mongoose.Types.ObjectId()
    const issue = await model('issue').create({ projectId, number: 9001, title: 'Linked', type: 'T', description: 'd', activityId: link, systemId: link, assetId: link })
    assert.strictEqual((await call('patch', `/api/issues/${issue._id}`, { activityId: null, systemId: null, assetId: null }, owner)).status, 200)
    const saved = await model('issue').findById(issue._id).lean()
    assert.deepStrictEqual([saved.activityId, saved.systemId, saved.assetId].map((v) => v || null), [null, null, null])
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
