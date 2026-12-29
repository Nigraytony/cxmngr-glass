const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb, withCsrf } = require('./testUtils')
const { defaultPermissionsForRole } = require('../utils/defaultProjectRoleTemplates')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// The server logs who created, changed or deleted a record, whoever does it.
describe('Record logs', function () {
  this.timeout(30000)
  let app, Project, executeTool, owner, contractor, projectId
  const call = (method, path, body, who = owner) => withCsrf(request(app)[method](path)).set('Authorization', `Bearer ${who.token}`).send(body)
  const ok = async (...args) => {
    const r = await call(...args)
    assert.ok(r.status < 300, `${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const register = async (email, firstName) => {
    const r = await withCsrf(request(app).post('/api/users/register')).send({ email, password: 'password123', firstName, lastName: 'L', company: 'T' })
    return { email, token: r.body.accessToken, id: r.body.user._id }
  }
  const projectLogs = async (who) => (await ok('get', `/api/projects/${projectId}/logs?limit=500`, undefined, who)).items
  const clearProjectLogs = () => Project.updateOne({ _id: projectId }, { $set: { logs: [] } })

  const KINDS = [
    ['spaces', 'space', { title: 'Lobby', type: 'Room' }, { title: 'Main Lobby' }, 'title'],
    ['activities', 'activity', { name: 'Site visit', type: 'Other', status: 'published' }, { location: 'Roof' }, 'location'],
    ['issues', 'issue', { title: 'Leak', description: 'Wet', severity: 'High' }, { severity: 'Low' }, 'severity'],
    ['equipment', 'equipment', { tag: 'AHU-1', title: 'Air handler', type: 'AHU' }, { status: 'Installed' }, 'status'],
    ['systems', 'system', { name: 'Chilled water', tag: 'CHW' }, { type: 'Hydronic' }, 'type'],
    ['tasks', 'task', { name: 'Kickoff' }, { status: 'Completed' }, 'status'],
    ['templates', 'template', { tag: 'VAV', title: 'VAV box', type: 'VAV' }, { title: 'VAV box 2' }, 'title'],
  ]

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    ;({ executeTool } = require('../utils/agentTools'))
    // eslint-disable-next-line no-await-in-loop
    while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 50))
    await clearDb()
    owner = await register('owner@example.com', 'Olive')
    contractor = await register('contractor@example.com', 'Carl')
    projectId = (await call('post', '/api/projects', { userId: owner.id, name: 'P', client: 'C' })).body._id
    await Project.updateOne({ _id: projectId }, {
      $set: { isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { activities: true, tasks: true, templates: true } },
      $push: { team: { _id: contractor.id, email: contractor.email, firstName: 'Carl', lastName: 'L', role: 'Contractor', status: 'active', permissions: defaultPermissionsForRole('Contractor') } },
    })
  })
  beforeEach(clearProjectLogs)
  after(async () => {
    await clearDb()
    await mongoose.disconnect()
  })

  for (const [kind, type, fields, change, field] of KINDS) {
    it(`logs creating, changing and deleting ${kind}`, async () => {
      const made = await ok('post', `/api/${kind}`, { projectId, project: projectId, ...fields })
      const base = `/api/${kind}/${made._id}`
      assert.ok(!(await ok('patch', base, { projectId, ...change })).error)
      // Saving the same again changes nothing.
      await ok('patch', base, { projectId, ...change })

      const logs = await ok('get', `${base}/logs`)
      assert.deepStrictEqual(logs.map((l) => l.type), ['update', 'create'])
      assert.ok(logs.every((l) => l.by === 'Olive L' && l.message && l.ts))
      assert.deepStrictEqual(logs[0].details.changes.map((c) => c.field), [field])
      assert.strictEqual(logs[0].details.changes[0].to, change[field])

      await ok('delete', base)
      const project = await projectLogs(owner)
      assert.deepStrictEqual(project.map((l) => l.type), ['delete', 'update', 'create'].map((a) => `${type}.${a}`))
      assert.ok(project.every((l) => l.by === 'Olive L' && l.message.includes(fields.tag || fields.title || fields.name || '') || l.message.includes('Main Lobby') || l.message.includes('Chilled')), JSON.stringify(project))
    })

    it(`keeps the logs of ${kind} to those who may open them`, async () => {
      const made = await ok('post', `/api/${kind}`, { projectId, project: projectId, ...fields })
      const outsider = await register(`outsider-${kind}@example.com`, 'Out')
      assert.strictEqual((await call('get', `/api/${kind}/${made._id}/logs`, undefined, outsider)).status, 403)
      assert.strictEqual((await withCsrf(request(app).get(`/api/${kind}/${made._id}/logs`))).status, 401)
    })
  }

  it('does not send logs along with tasks, systems and templates', async () => {
    for (const [kind, , fields] of KINDS.filter(([k]) => ['tasks', 'systems', 'templates'].includes(k))) {
      const made = await ok('post', `/api/${kind}`, { projectId, ...fields, logs: [{ type: 'forged' }] }) // eslint-disable-line no-await-in-loop
      const path = `/api/${kind}/${made._id}`
      const saved = await ok('patch', path, { projectId, description: 'x', logs: [{ type: 'forged' }] }) // eslint-disable-line no-await-in-loop
      assert.ok(!saved.logs && !(await ok('get', path)).logs, kind) // eslint-disable-line no-await-in-loop
      const types = (await ok('get', `${path}/logs`)).map((l) => l.type) // eslint-disable-line no-await-in-loop
      assert.deepStrictEqual(types, ['update', 'create'], kind)
    }
  })

  it('shows Project Logs to the whole team, without kinds they may not open', async () => {
    await ok('post', '/api/spaces', { project: projectId, title: 'Roof', type: 'Roof' })
    await Project.updateOne({ _id: projectId }, { $push: { logs: { type: 'archive', ts: new Date() } } })
    assert.deepStrictEqual((await projectLogs(contractor)).map((l) => l.type).sort(), ['archive', 'space.create'])

    const team = { _id: projectId, 'team.email': contractor.email }
    const permissions = defaultPermissionsForRole('Contractor')
    await Project.updateOne(team, { $set: { 'team.$.permissions': permissions.filter((p) => p !== 'spaces.read'), 'team.$.role': 'Nobody' } })
    assert.deepStrictEqual((await projectLogs(contractor)).map((l) => l.type), ['archive'])
    await Project.updateOne(team, { $set: { 'team.$.permissions': permissions, 'team.$.role': 'Contractor' } })
  })

  it('does not name draft activities in Project Logs', async () => {
    const draft = await ok('post', '/api/activities', { projectId, name: 'Secret visit', type: 'Other', status: 'draft' })
    await ok('patch', `/api/activities/${draft._id}`, { location: 'Roof' })
    await ok('delete', `/api/activities/${draft._id}`)
    const logs = await projectLogs(contractor)
    assert.strictEqual(logs.length, 3)
    assert.ok(!JSON.stringify(logs).includes('Secret'))
  })

  it('logs a comment from someone who may not edit the issue', async () => {
    const issue = await ok('post', '/api/issues', { projectId, title: 'Leak', description: 'Wet' })
    await Project.updateOne({ _id: projectId, 'team.email': contractor.email }, { $set: { 'team.$.permissions': ['issues.read'], 'team.$.role': 'Nobody' } })
    await ok('patch', `/api/issues/${issue._id}`, { comments: [{ text: 'On it' }] }, contractor)
    const [last] = await ok('get', `/api/issues/${issue._id}/logs`)
    assert.strictEqual(last.by, 'Carl L')
    assert.deepStrictEqual(last.details.changes.map((c) => c.field), ['comments'])
  })

  it('logs what the Agent does for someone', async () => {
    const context = { projectId, access: { user: { _id: owner.id, firstName: 'Olive', lastName: 'L' }, can: async () => true } }
    const { record } = await executeTool('create_space', { name: 'Penthouse' }, context)
    await executeTool('update_space', { id: String(record._id), name: 'Penthouse 2' }, context)
    const logs = await ok('get', `/api/spaces/${record._id}/logs`)
    assert.deepStrictEqual(logs.map((l) => [l.type, l.by, l.source]), [['update', 'Olive L', 'agent'], ['create', 'Olive L', 'agent']])
    assert.ok(logs[1].message.endsWith('(by the Agent)'))
    assert.strictEqual((await projectLogs(owner)).length, 2)
  })

  it('logs imported and grouped tasks', async () => {
    const csv = 'taskId,name,wbs\nT1,Design,1\nT2,Review,1.1\n'
    await withCsrf(request(app).post(`/api/tasks/import?projectId=${projectId}`)).set('Authorization', `Bearer ${owner.token}`)
      .field('projectId', projectId).attach('file', Buffer.from(csv), 'tasks.csv').expect(201)
    const { tasks } = await ok('get', `/api/tasks?projectId=${projectId}&q=Design`)
    await ok('patch', `/api/tasks/subtree/${tasks[0]._id}`, { status: 'Completed', percentComplete: 100 })
    assert.deepStrictEqual((await ok('get', `/api/tasks/${tasks[0]._id}/logs`)).map((l) => l.type), ['update', 'import'])
    await ok('delete', `/api/tasks/subtree/${tasks[0]._id}`)
    assert.deepStrictEqual((await projectLogs(owner)).map((l) => l.type), ['task.delete', 'task.update', 'task.import'])
  })

  it('ignores the copies older versions of the app send', async () => {
    const space = await ok('post', '/api/spaces', { project: projectId, title: 'Atrium', type: 'Room' })
    await ok('post', `/api/spaces/${space._id}/logs`, { type: 'create', message: 'Space created: Atrium' })
    await ok('post', `/api/spaces/${space._id}/logs`, { type: 'equipment.add', message: 'Equipment added to space' })
    await ok('post', `/api/projects/${projectId}/logs`, { type: 'activity.create', message: 'x' })
    assert.deepStrictEqual((await ok('get', `/api/spaces/${space._id}/logs`)).map((l) => l.type), ['equipment.add', 'create'])
    assert.deepStrictEqual((await projectLogs(owner)).map((l) => l.type), ['space.create'])
  })

  // Logs must not tell anyone more than the pages themselves would.
  describe('do not get around what a role may see', () => {
    const READ = ['spaces', 'activities', 'issues', 'equipment', 'systems', 'tasks', 'templates', 'equipment.checklists', 'equipment.functionalTests'].map((k) => `${k}.read`)
    const allow = (permissions) => Project.updateOne({ _id: projectId, 'team.email': contractor.email }, { $set: { 'team.$.permissions': permissions, 'team.$.role': 'Nobody' } })
    const addProjectLogs = (...logs) => Project.updateOne({ _id: projectId }, { $push: { logs: { $each: logs.map((l) => ({ ts: new Date(), ...l })) } } })
    const seen = async (who = contractor) => JSON.stringify(await projectLogs(who))
    beforeEach(() => allow(READ))

    it('sends logs only from the logs routes', async () => {
      await addProjectLogs({ type: 'update', message: 'SECRET' })
      const responses = {
        'project list': await ok('get', '/api/projects', undefined, contractor),
        project: await ok('get', `/api/projects/${projectId}`, undefined, contractor),
        'saved project': await ok('put', `/api/projects/${projectId}`, { location: 'X' }),
        'project status': await ok('patch', `/api/projects/${projectId}/status`, { status: 'Active' }),
        me: await ok('get', '/api/users/me', undefined, contractor),
      }
      for (const [kind, , fields, change] of KINDS) {
        const made = await ok('post', `/api/${kind}`, { projectId, project: projectId, ...fields }) // eslint-disable-line no-await-in-loop
        const model = mongoose.model({ spaces: 'Space', activities: 'Activity', issues: 'Issue', equipment: 'Equipment', systems: 'System', tasks: 'Task', templates: 'Template' }[kind])
        await model.updateOne({ _id: made._id }, { $push: { logs: { type: 'note', message: 'SECRET' } } }) // eslint-disable-line no-await-in-loop
        const path = `/api/${kind}/${made._id}`
        responses[`${kind} create`] = made
        responses[`${kind} read`] = await ok('get', path, undefined, contractor) // eslint-disable-line no-await-in-loop
        responses[`${kind} read with photos`] = await ok('get', `${path}?includePhotos=1&includeAttachments=1`, undefined, contractor) // eslint-disable-line no-await-in-loop
        responses[`${kind} save`] = await ok('patch', path, { projectId, ...change }) // eslint-disable-line no-await-in-loop
        const agent = await executeTool(`get_${kind === 'activities' ? 'activity' : kind.replace(/s$/, '')}`, { id: String(made._id) }, { projectId, access: { user: { _id: contractor.id }, can: async () => true } }) // eslint-disable-line no-await-in-loop
        responses[`${kind} by the Agent`] = agent
      }
      const leaks = Object.keys(responses).filter((k) => JSON.stringify(responses[k]).includes('SECRET'))
      assert.deepStrictEqual(leaks, [])
    })

    it("keeps a draft activity's logs from people who can't open it", async () => {
      const draft = await ok('post', '/api/activities', { projectId, name: 'Secret visit', type: 'Other', status: 'draft' })
      assert.strictEqual((await call('get', `/api/activities/${draft._id}`, undefined, contractor)).status, 404)
      assert.strictEqual((await call('get', `/api/activities/${draft._id}/logs`, undefined, contractor)).status, 404)
      assert.strictEqual((await ok('get', `/api/activities/${draft._id}/logs`)).length, 1)
    })

    it('hides drafts named in entries from older versions', async () => {
      const draft = await ok('post', '/api/activities', { projectId, name: 'Secret visit', type: 'Other', status: 'draft' })
      const open = await ok('post', '/api/activities', { projectId, name: 'Open visit', type: 'Other', status: 'published' })
      await clearProjectLogs()
      const old = (id, name) => ({ type: 'activity.update', message: `Activity updated: ${name}`, details: { id, changes: { name: { to: name } } } })
      await addProjectLogs(old(draft._id, 'Secret visit'), old(open._id, 'Open visit'), old(String(new mongoose.Types.ObjectId()), 'Secret deleted'))
      const text = await seen()
      assert.ok(text.includes('Open visit') && !text.includes('Secret'), text)
      assert.ok((await seen(owner)).includes('Secret deleted'))
    })

    it('shows checklist and test entries only to people who may open that record', async () => {
      const send = (body) => ok('post', `/api/projects/${projectId}/logs`, body)
      await send({ type: 'section_created', module: 'checklists', scope: { entity: 'system' }, title: 'Pump checks', message: 'Pump checks' })
      await send({ type: 'fpt_issue_created', module: 'fpt', scope: { entity: 'Equipment' }, message: 'Fan test' })
      await send({ type: 'section_edited', module: 'checklists', message: 'Of unknown origin' })
      let text = await seen()
      assert.ok(text.includes('Pump checks') && text.includes('Fan test') && !text.includes('unknown origin'), text)
      await allow(READ.filter((p) => p !== 'systems.read' && p !== 'issues.read'))
      text = await seen()
      assert.ok(!text.includes('Pump checks') && !text.includes('Fan test'), text)
      assert.ok((await seen(owner)).includes('unknown origin'))
    })

    it('keeps the details of project changes to people who manage the project', async () => {
      await addProjectLogs({ type: 'create', message: 'Project created: P', details: { stripeSubscriptionId: 'sub_1', team: [{ email: 'private@example.com' }] } }, { type: 'something.else', message: 'Odd entry' })
      const text = await seen()
      assert.ok(text.includes('Project created: P') && !/sub_1|private@|Odd entry/.test(text), text)
      assert.ok((await seen(owner)).includes('private@example.com'))
    })

    it("keeps other kinds out of a record's logs", async () => {
      const space = await ok('post', '/api/spaces', { project: projectId, title: 'Roof', type: 'Roof' })
      const unit = await ok('post', '/api/equipment', { projectId, tag: 'AHU-9', title: 'Unit', type: 'AHU' })
      await ok('post', `/api/spaces/${space._id}/logs`, { type: 'equipment.add', message: 'Equipment added to space', details: { tag: 'AHU-9' } })
      await ok('post', `/api/equipment/${unit._id}/logs`, { type: 'issue.create', message: 'Issue created for component', details: { title: 'Hidden leak' } })
      const logs = async (path) => JSON.stringify(await ok('get', `/api/${path}/logs`, undefined, contractor))
      assert.ok((await logs(`spaces/${space._id}`)).includes('AHU-9') && (await logs(`equipment/${unit._id}`)).includes('Hidden leak'))
      await allow(['spaces.read'])
      assert.ok(!(await logs(`spaces/${space._id}`)).includes('AHU-9'))
      await allow(['equipment.read'])
      assert.ok(!(await logs(`equipment/${unit._id}`)).includes('Hidden leak'))
    })

    it('gives nothing to people who are only invited or have left', async () => {
      const team = { _id: projectId, 'team.email': contractor.email }
      await Project.updateOne(team, { $set: { 'team.$.status': 'invited' } })
      const status = (await call('get', `/api/projects/${projectId}/logs`, undefined, contractor)).status
      await Project.updateOne(team, { $set: { 'team.$.status': 'active' } })
      assert.strictEqual(status, 403)
    })

    it('signs entries with the person who is signed in', async () => {
      const space = await ok('post', '/api/spaces', { project: projectId, title: 'Roof', type: 'Roof' })
      await clearProjectLogs()
      await ok('post', `/api/projects/${projectId}/logs`, { type: 'section_created', by: 'Olive L', scope: { entity: 'equipment' } }, contractor)
      await ok('post', `/api/projects/${projectId}/logs`, { type: 'space.delete', by: 'Olive L', message: 'Space deleted: Roof' }, contractor)
      await ok('post', `/api/spaces/${space._id}/logs`, { type: 'attributes.update', by: 'Someone else' })
      assert.deepStrictEqual((await projectLogs(owner)).map((l) => [l.type, l.by]), [['section_created', 'Carl L']])
      assert.strictEqual((await ok('get', `/api/spaces/${space._id}/logs`))[0].by, 'Olive L')
    })
  })
})
