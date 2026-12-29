const request = require('supertest')
const mongoose = require('mongoose')
const assert = require('assert')
const XLSX = require('xlsx')
const { clearDb, withCsrf } = require('./testUtils')
const { defaultPermissionsForRole } = require('../utils/defaultProjectRoleTemplates')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

// What the server sends about a project, its equipment and its systems depends on the role.
describe('Data by role', function () {
  this.timeout(30000)
  let app, Project, Equipment, System, executeTool, loadAccess, toolProblem, owner, member, projectId, unit, system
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
  const READ = defaultPermissionsForRole('Contractor')
  const NEITHER = READ.filter((p) => !/checklists|functionalTests/.test(p))
  const as = (permissions, role = 'Contractor') => Project.updateOne({ _id: projectId, 'team.email': member.email }, { $set: { 'team.$.permissions': permissions, 'team.$.role': role } })
  const CONTENT = {
    checklists: [{ number: 1, title: 'SECRET-LIST', responsible: 'Electrical Contractor', questions: [{ number: 1, question_text: 'Q' }] }],
    functionalTests: [{ number: 1, name: 'SECRET-TEST', kind: 'sequence', rows: [] }],
    fptSignatures: [{ title: 'SECRET-SIGN' }],
  }
  const reset = async () => {
    await Equipment.updateOne({ _id: unit }, { $set: CONTENT })
    await System.updateOne({ _id: system }, { $set: CONTENT })
  }

  before(async () => {
    if (!String(process.env.MONGODB_URI || '').startsWith('mongodb')) process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* not loaded */ }
    app = require('../index.js')
    Project = require('../models/project')
    Equipment = require('../models/equipment')
    System = require('../models/system')
    ;({ executeTool } = require('../utils/agentTools'))
    ;({ loadAccess, toolProblem } = require('../utils/agentPermissions'))
    // eslint-disable-next-line no-await-in-loop
    while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 50))
    await clearDb()
    owner = await register('owner@example.com', 'Olive')
    member = await register('member@example.com', 'Max')
    projectId = (await call('post', '/api/projects', { userId: owner.id, name: 'P', client: 'C' })).body._id
    await Project.updateOne({ _id: projectId }, {
      $set: {
        isActive: true, subscriptionTier: 'premium', subscriptionFeatures: { activities: true, tasks: true, templates: true }, stripeSubscriptionId: 'sub_SECRET', stripeLastInvoiceId: 'in_SECRET',
        stripeDefaultPaymentMethod: { last4: '4242' }, billingAdminSetBy: owner.id, 'addons.oprWorkshop': { enabled: true, stripePaymentIntentId: 'pi_SECRET' },
      },
      $push: { team: { $each: [
        { _id: member.id, email: member.email, firstName: 'Max', lastName: 'L', role: 'Contractor', status: 'active', permissions: READ },
        { email: 'invitee@example.com', firstName: 'Ina', role: 'Client', status: 'invited', permissions: ['tasks.read'] },
      ] } },
    })
    unit = (await ok('post', '/api/equipment', { projectId, tag: 'AHU-1', title: 'Unit', type: 'AHU' }))._id
    system = (await ok('post', '/api/systems', { projectId, name: 'CHW' }))._id
  })
  beforeEach(async () => { await reset(); await as(READ) })
  after(async () => {
    await clearDb()
    await mongoose.disconnect()
  })

  const reads = async (who = member) => {
    const res = await withCsrf(request(app).get(`/api/equipment/export?projectId=${projectId}`)).set('Authorization', `Bearer ${who.token}`).buffer().parse((r, cb) => {
      const parts = []
      r.on('data', (d) => parts.push(d)); r.on('end', () => cb(null, Buffer.concat(parts)))
    })
    assert.strictEqual(res.status, 200)
    const book = XLSX.read(res.body)
    const access = await loadAccess(who.id, projectId)
    return {
      equipment: await ok('get', `/api/equipment/${unit}`, undefined, who),
      'equipment with photos': await ok('get', `/api/equipment/${unit}?includePhotos=true`, undefined, who),
      'equipment list': await ok('get', `/api/equipment?projectId=${projectId}&includeDetails=1`, undefined, who),
      'equipment of project': await ok('get', `/api/equipment/project/${projectId}`, undefined, who),
      export: book.SheetNames.map((n) => XLSX.utils.sheet_to_csv(book.Sheets[n])),
      system: await ok('get', `/api/systems/${system}`, undefined, who),
      systems: await ok('get', `/api/systems/project/${projectId}`, undefined, who),
      agent: await executeTool('get_equipment', { id: unit }, { projectId, access }),
    }
  }
  const showing = (responses, text) => Object.keys(responses).filter((k) => JSON.stringify(responses[k]).includes(text))

  it('sends checklists and tests to roles that may read them', async () => {
    const all = await reads()
    assert.deepStrictEqual(showing(all, 'SECRET-LIST'), ['equipment with photos', 'export', 'system', 'systems', 'agent'])
    assert.deepStrictEqual(showing(all, 'SECRET-TEST'), ['equipment', 'equipment with photos', 'export', 'system', 'systems', 'agent'])
    assert.strictEqual(all.system.hiddenContent, undefined)
  })

  it('leaves out what a role may not read', async () => {
    await as(NEITHER)
    let all = await reads()
    assert.deepStrictEqual(showing(all, 'SECRET'), [])
    assert.deepStrictEqual(all['equipment with photos'].hiddenContent, ['checklists', 'functionalTests'])
    assert.ok(!('checklists' in all.system) && !('functionalTests' in all.system))
    await as([...NEITHER, 'equipment.checklists.read'])
    all = await reads()
    assert.ok(showing(all, 'SECRET-LIST').includes('system'))
    assert.deepStrictEqual(showing(all, 'SECRET-TEST'), [])
    assert.deepStrictEqual(showing(all, 'SECRET-SIGN'), [])
  })

  it('does not reveal or clear them when something else is saved', async () => {
    await as([...NEITHER, 'equipment.update', 'systems.update'])
    const { __v } = await Equipment.findById(unit).lean()
    const answers = [
      await call('patch', `/api/equipment/${unit}`, { title: 'New title' }, member),
      await call('patch', `/api/systems/${system}`, { name: 'CHW 2' }, member),
      await withCsrf(request(app).patch(`/api/equipment/${unit}`)).set('Authorization', `Bearer ${member.token}`).set('If-Match', String(__v - 1)).send({ title: 'Stale' }),
    ]
    assert.deepStrictEqual(answers.slice(0, 2).map((r) => r.status), [200, 200])
    // Send back what the page received, as its Save button does.
    const page = await ok('get', `/api/equipment/${unit}?includePhotos=true`, undefined, member)
    const { _id, photos, attachments, issues, ...form } = page
    answers.push(await call('patch', `/api/equipment/${unit}`, { ...form, title: 'Saved' }, member))
    assert.strictEqual(answers[3].status, 200, JSON.stringify(answers[3].body))
    assert.ok(!JSON.stringify(answers.map((r) => r.body)).includes('SECRET'))
    const stored = [await Equipment.findById(unit).lean(), await System.findById(system).lean()]
    for (const r of stored) assert.ok(r.checklists.length === 1 && r.functionalTests.length === 1 && r.fptSignatures.length === 1)
    assert.strictEqual(stored[0].hiddenContent, undefined)
  })

  it('shows checklists to whoever answers or edits them', async () => {
    await as(NEITHER, 'Electrical Contractor')
    assert.ok(showing(await reads(), 'SECRET-LIST').includes('equipment with photos'))
    await as([...NEITHER, 'equipment.checklists.update'])
    assert.ok(showing(await reads(), 'SECRET-LIST').includes('system'))
  })

  it("keeps the Agent's reading tools to the same rules", async () => {
    const problem = async (tool) => toolProblem(await loadAccess(member.id, projectId), tool, { record_type: 'equipment', id: unit })
    assert.strictEqual(await problem('get_checklist_section'), '')
    await as(NEITHER)
    assert.ok(/view equipment checklists/.test(await problem('get_checklist_section')))
    assert.ok(/view equipment functional tests/.test(await problem('get_functional_test')))
  })

  const projects = async (who) => ({
    project: await ok('get', `/api/projects/${projectId}`, undefined, who),
    list: await ok('get', '/api/projects', undefined, who),
    me: await ok('get', '/api/users/me', undefined, who),
  })

  it('sends billing details only to those who manage billing', async () => {
    const seen = await projects(member)
    assert.deepStrictEqual(showing(seen, 'SECRET'), [])
    assert.ok(!/stripe|billingAdmin|4242/.test(JSON.stringify([seen.project, seen.list, seen.me.projects])))
    assert.strictEqual(seen.project.addons.oprWorkshop.enabled, true)
    assert.strictEqual(seen.project.subscriptionTier, 'premium')
    await as([...READ, 'projects.update'])
    const saved = await ok('put', `/api/projects/${projectId}`, { location: 'X' }, member)
    assert.ok(!/stripe|SECRET/.test(JSON.stringify(saved)))
    assert.strictEqual((await Project.findById(projectId).lean()).stripeSubscriptionId, 'sub_SECRET')
    assert.deepStrictEqual(showing(await projects(owner), 'sub_SECRET'), ['project', 'list'])
    const invoices = async (who) => (await call('get', `/api/projects/${projectId}/invoices`, undefined, who)).status
    assert.deepStrictEqual([await invoices(member), await invoices(owner)], [403, 200])
    await Project.updateOne({ _id: projectId }, { $set: { billingAdminUserId: member.id } })
    assert.strictEqual(await invoices(member), 200)
    assert.ok(showing(await projects(member), 'sub_SECRET').includes('project'))
    await Project.updateOne({ _id: projectId }, { $set: { billingAdminUserId: null } })
  })

  it('lets only those who manage billing change the plan', async () => {
    // No real price, so the request stops before it would reach Stripe.
    const change = async (who) => (await call('post', `/api/projects/${projectId}/change-plan`, { priceId: 'none' }, who)).status
    await as([...READ, 'projects.update'])
    assert.strictEqual(await change(member), 403)
    await as([], 'CxA')
    assert.strictEqual(await change(member), 403)
    assert.ok([400, 503].includes(await change(owner)))
    await as([])
    await Project.updateOne({ _id: projectId }, { $set: { billingAdminUserId: member.id } })
    assert.ok([400, 503].includes(await change(member)))
    await Project.updateOne({ _id: projectId }, { $set: { billingAdminUserId: null } })
  })

  it('shows the team to each other, but not invited addresses or what others may do', async () => {
    const byName = async (who) => Object.fromEntries((await ok('get', `/api/projects/${projectId}`, undefined, who)).team.map((m) => [m.firstName, m]))
    let team = await byName(member)
    assert.strictEqual(team.Olive.email, owner.email)
    assert.strictEqual(team.Olive.permissions, undefined)
    assert.deepStrictEqual(team.Max.permissions, READ)
    assert.ok(team.Ina && team.Ina.role === 'Client' && !('email' in team.Ina))
    assert.ok(!JSON.stringify(await projects(member)).includes('invitee@'))
    await as([...READ, 'projects.users.manage'])
    team = await byName(member)
    assert.ok(team.Ina.email === 'invitee@example.com' && team.Ina.permissions.length === 1)
  })
})
