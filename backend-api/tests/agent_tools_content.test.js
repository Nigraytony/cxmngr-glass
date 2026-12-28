// Integration tests for the small content tools on templates AND equipment,
// batch equipment creation, additive template application, compact model
// results, and same-record serialisation in the runner.
const mongoose = require('mongoose')
const assert = require('assert')
const { clearDb } = require('./testUtils')

process.env.NODE_ENV = process.env.NODE_ENV || 'test'

describe('Agent tools — template & equipment content', function () {
  this.timeout(30000)
  let executeTool
  let compactForModel
  let runToolCalls
  let Equipment
  let Template
  let projectId

  before(async () => {
    if (!process.env.MONGODB_URI || !String(process.env.MONGODB_URI).startsWith('mongodb')) {
      process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test'
    }
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
    try { delete require.cache[require.resolve('../index')] } catch (e) { /* ignore */ }
    require('../index.js')
    const deadline = Date.now() + 10000
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 100))
    }
    if (mongoose.connection.readyState !== 1) throw new Error('Failed to connect to mongo')
    ;({ executeTool, compactForModel } = require('../utils/agentTools'))
    ;({ runToolCalls } = require('../utils/agentRunner'))
    Equipment = require('../models/equipment')
    Template = require('../models/template')
  })

  after(async () => {
    try { await mongoose.disconnect() } catch (e) { /* ignore */ }
  })

  beforeEach(async () => {
    await clearDb()
    projectId = new mongoose.Types.ObjectId()
  })

  const ctx = () => ({ projectId })

  async function makeTemplate() {
    const t = await executeTool('create_template', {
      tag: 'AHU-STD', title: 'AHU Standard', type: 'Air Handler',
      attributes: [{ key: 'Airflow (CFM)' }, { key: 'Motor HP' }],
      components: [{ tag: 'SF-1', type: 'Fan', title: 'Supply Fan' }],
    }, ctx())
    assert.strictEqual(t.success, true, JSON.stringify(t))
    const id = String(t.record._id)
    const s = await executeTool('add_checklist_section', { record_type: 'template', id, title: 'Installation', questions: ['Unit level', 'Filters installed'] }, ctx())
    assert.strictEqual(s.success, true, JSON.stringify(s))
    const f = await executeTool('add_functional_test', { record_type: 'template', id, name: 'Cooling Mode', kind: 'sequence', steps: [{ step: 'Raise zone temp', expected: 'CHW valve opens' }] }, ctx())
    assert.strictEqual(f.success, true, JSON.stringify(f))
    return id
  }

  it('builds a template in small steps and outlines it', async function () {
    const id = await makeTemplate()
    const got = await executeTool('get_template', { id }, ctx())
    assert.strictEqual(got.success, true)
    assert.deepStrictEqual(got.content, { attributes: 2, components: 1, checklistSections: 1, checklistQuestions: 2, functionalTests: 1 })
    assert.deepStrictEqual(got.outline.functionalTests, [{ number: 'FPT-1', name: 'Cooling Mode', kind: 'sequence', steps: 1 }])
    const tpl = await Template.findById(id).lean()
    assert.strictEqual(tpl.checklists[0].questions[1].question_text, 'Filters installed')
    assert.ok(tpl.components[0].id, 'component gets an id')
  })

  it('creates a batch of equipment from a template and skips taken tags', async function () {
    const templateId = await makeTemplate()
    await executeTool('create_equipment', { tag: 'AHU-2', title: 'AHU-2', type: 'Air Handler' }, ctx())
    const r = await executeTool('create_equipment_from_template', {
      templateId,
      items: [{ tag: 'AHU-1', attributes: [{ key: 'Motor HP', value: '15' }] }, { tag: 'AHU-2' }, { tag: 'AHU-3', title: 'Roof AHU' }],
    }, ctx())
    assert.strictEqual(r.success, true, JSON.stringify(r))
    assert.strictEqual(r.count, 2)
    assert.deepStrictEqual(r.skipped.map((s) => s.tag), ['AHU-2'])
    const ahu1 = await Equipment.findOne({ projectId, tag: 'AHU-1' }).lean()
    assert.strictEqual(ahu1.checklists.length, 1)
    assert.strictEqual(ahu1.functionalTests.length, 1)
    assert.strictEqual(ahu1.attributes.find((a) => a.key === 'Motor HP').value, '15')
    assert.strictEqual(String(ahu1.template), templateId)
    assert.strictEqual((await Equipment.findOne({ projectId, tag: 'AHU-3' }).lean()).title, 'Roof AHU')
  })

  it('applies a template to existing equipment without losing recorded answers', async function () {
    const templateId = await makeTemplate()
    const eq = await executeTool('create_equipment', { tag: 'AHU-9', title: 'AHU-9', type: 'Air Handler' }, ctx())
    const id = String(eq.record._id)
    // Equipment already has its own "Installation" section with an answer.
    await executeTool('add_checklist_section', { record_type: 'equipment', id, title: 'Installation', questions: ['Site specific check'] }, ctx())
    await Equipment.updateOne({ _id: id }, { $set: { 'checklists.0.questions.0.answer': 'yes' } })

    const r = await executeTool('apply_template_to_equipment', { templateId, equipmentIds: [id] }, ctx())
    assert.strictEqual(r.success, true, JSON.stringify(r))
    assert.deepStrictEqual(r.applied[0].added, { checklistSections: 0, functionalTests: 1, components: 1, attributes: 2 })
    const fresh = await Equipment.findById(id).lean()
    assert.strictEqual(fresh.checklists.length, 1)
    assert.strictEqual(fresh.checklists[0].questions[0].answer, 'yes')
    assert.strictEqual(fresh.functionalTests[0].name, 'Cooling Mode')
    assert.strictEqual(String(fresh.template), templateId)
  })

  it('edits equipment content with the same tools as templates', async function () {
    const eq = await executeTool('create_equipment', { tag: 'P-1', title: 'P-1', type: 'Pump' }, ctx())
    const id = String(eq.record._id)
    const add = await executeTool('add_functional_test', { record_type: 'equipment', id, name: 'Start/Stop', kind: 'sequence', steps: [{ step: 'Command on' }] }, ctx())
    assert.strictEqual(add.success, true, JSON.stringify(add))
    const upd = await executeTool('update_functional_test', { record_type: 'equipment', id, test_number: 'FPT-1', add_steps: [{ step: 'Command off', expected: 'Pump stops' }] }, ctx())
    assert.strictEqual(upd.change.updatedTest.steps, 2)
    const comps = await executeTool('upsert_components', { record_type: 'equipment', id, components: [{ tag: 'M-1', type: 'Motor' }] }, ctx())
    assert.strictEqual(comps.change.componentsAdded, 1)
    const attrs = await executeTool('set_attributes', { record_type: 'equipment', id, attributes: [{ key: 'GPM', value: '450' }] }, ctx())
    assert.strictEqual(attrs.content.attributes, 1)
    const detail = await executeTool('get_functional_test', { record_type: 'equipment', id, test_number: 'start/stop' }, ctx())
    assert.deepStrictEqual(detail.test.steps.map((s) => s.step), ['Command on', 'Command off'])
    const link = add.recordType
    assert.strictEqual(link, 'equipment')
  })

  it('returns actionable errors for bad targets', async function () {
    const wrongType = await executeTool('add_checklist_section', { record_type: 'system', id: String(new mongoose.Types.ObjectId()), title: 'x', questions: [] }, ctx())
    assert.match(wrongType.error, /record_type/)
    const missing = await executeTool('add_checklist_section', { record_type: 'equipment', id: String(new mongoose.Types.ObjectId()), title: 'x', questions: [] }, ctx())
    assert.match(missing.error, /No equipment/)
    const otherProject = await executeTool('create_equipment', { tag: 'X', title: 'X', type: 'Fan' }, { projectId: new mongoose.Types.ObjectId() })
    const cross = await executeTool('set_attributes', { record_type: 'equipment', id: String(otherProject.record._id), attributes: [{ key: 'a' }] }, ctx())
    assert.strictEqual(cross.success, false, 'must not edit another project\'s record')
  })

  it('gives the model a compact view of big records', async function () {
    const templateId = await makeTemplate()
    const r = await executeTool('create_equipment_from_template', { templateId, items: [{ tag: 'AHU-1' }] }, ctx())
    const full = await executeTool('update_equipment', { id: String(r.records[0]._id), status: 'In Progress' }, ctx())
    assert.ok(Array.isArray(full.record.checklists), 'UI still gets the full record')
    const compact = compactForModel('update_equipment', full)
    assert.strictEqual(compact.record.checklists, undefined)
    assert.strictEqual(compact.record.tag, 'AHU-1')
    assert.strictEqual(compact.content.checklistSections, 1)
  })

  it('runs parallel edits to one record in order so none are lost', async function () {
    const eq = await executeTool('create_equipment', { tag: 'AHU-5', title: 'AHU-5', type: 'Air Handler' }, ctx())
    const id = String(eq.record._id)
    const calls = ['A', 'B', 'C', 'D', 'E'].map((t, i) => ({ id: `c${i}`, name: 'add_checklist_section', input: { record_type: 'equipment', id, title: `Section ${t}`, questions: ['q'] } }))
    const ledger = []
    const results = await runToolCalls(calls, { projectId, ledger, loadAccess: async () => ({ can: async () => true, user: { role: 'globaladmin' } }) })
    assert.ok(results.every((r) => r.result.success), JSON.stringify(results.map((r) => r.result)))
    const fresh = await Equipment.findById(id).lean()
    assert.deepStrictEqual(fresh.checklists.map((s) => s.title), ['Section A', 'Section B', 'Section C', 'Section D', 'Section E'])
    assert.strictEqual(ledger.length, 5)
    assert.strictEqual(results[0].entry.targets[0].link, `/app/equipment/${id}`)
  })
})
