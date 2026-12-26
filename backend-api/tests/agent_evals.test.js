// Checks the evaluation itself, without a provider: a scripted model gives a
// correct solution to every request (must pass), does nothing (must fail) and
// oversteps (must fail). See evals/agent/README.md.
const assert = require('assert')
const mongoose = require('mongoose')
const { clearDb } = require('./testUtils')
const cases = require('../evals/agent/cases')
const { range, steps, INSTALLATION } = require('../evals/agent/fixtures')
const { runCase } = require('../evals/agent/engine')
const { regressions, summarize, toMarkdown } = require('../evals/agent/report')
const Equipment = require('../models/equipment')
const Template = require('../models/template')
const Space = require('../models/space')

const call = (name, args) => ({ functionCall: { id: `${name}-${Math.random()}`, name, args } })
const eq = async (tag) => String((await Equipment.findOne({ tag }).lean())._id)
const tpl = async (query = {}) => String((await Template.findOne(query).lean())._id)
const each = (list, fn) => Promise.all(list.map(fn))

const QUESTIONS = ['Anchored and level', 'Clearances maintained', 'Power connected', 'Labels in place', 'Filters clean']
const TEST = steps(['Start the unit', 'Unit runs'], ['Change the setpoint', 'Output follows within 5%'], ['Restore the setpoint', 'Unit returns to normal'])
const section = (record_type, id, title, questions = QUESTIONS) => call('add_checklist_section', { record_type, id, title, questions })
const fpt = (record_type, id, name) => call('add_functional_test', { record_type, id, name, kind: 'sequence', steps: TEST })
const preset = (presetKey) => call('create_template_from_preset', { presetKey })
const NAMEPLATE = [['Make', 'Trane'], ['Model', 'CSAA025'], ['Serial Number', 'K21C09311'], ['Motor HP', '15'], ['Airflow (CFM)', '12,000']].map(([key, value]) => ({ key, value }))
const SCHEDULE = [
  ['AHU-1', 'Air Handler', 'Trane', 'CSAA012', { CFM: '6000', 'Motor HP': '7.5' }], ['AHU-2', 'Air Handler', 'Trane', 'CSAA025', { CFM: '12,000', 'Motor HP': '15' }],
  ['EF-1', 'Exhaust Fan', 'Greenheck', 'CUE-120', { CFM: '900' }], ['EF-2', 'Exhaust Fan', 'Greenheck', 'CUE-095', { 'Motor HP': '0.25' }],
  ['P-1', 'Pump', 'Bell & Gossett', 'e-1510', { GPM: '240' }], ['P-2', 'Pump', 'Bell & Gossett', 'e-1510', { GPM: '240' }], ['B-1', 'Boiler', 'Lochinvar', 'FBN1500', { 'Motor HP': '1.5' }],
]
const setStatus = (tags, status) => each(tags, async (t) => call('update_equipment', { id: await eq(t), status }))

// Each entry is one model turn: tool calls, or the text that ends the message.
const SOLUTIONS = {
  'equipment-own-content': [
    async () => { const id = await eq('AHU-1'); return [section('equipment', id, 'Installation'), section('equipment', id, 'Startup'), fpt('equipment', id, 'Supply Fan VFD Control'), fpt('equipment', id, 'Freeze Protection')] },
    'Done.'],
  'equipment-nameplate': [
    async () => { const id = await eq('AHU-1'); return [call('set_attributes', { record_type: 'equipment', id, attributes: NAMEPLATE }), call('upsert_components', { record_type: 'equipment', id, components: ['SF-1', 'RF-1', 'CC-1'].map((tag) => ({ tag, type: 'Part' })) })] },
    'Done.'],
  'equipment-batch-from-template': [
    'I will create 12 units. OK?',
    async () => { const spaceId = String((await Space.findOne({ title: 'Second Floor' }).lean())._id); return [call('create_equipment_from_template', { templateId: await tpl(), items: range('VAV-2-', 1, 12, 2).map((tag) => ({ tag, spaceId })) })] },
    'Done.'],
  'equipment-apply-template': [
    async () => [call('apply_template_to_equipment', { templateId: await tpl(), equipmentIds: await each(['CHWP-1', 'CHWP-2', 'CHWP-3'], eq) })],
    'Done.'],
  'equipment-edit-answered': [
    async () => [call('update_checklist_section', { record_type: 'equipment', id: await eq('AHU-1'), section_number: '1', edit_questions: [{ number: 2, question_text: 'MERV 13 filters installed and pressure drop recorded' }], add_questions: ['Condensate trap depth meets the fan static pressure'] })],
    'Done.'],
  'equipment-bulk-status': [() => setStatus(range('VAV-2-', 1, 6, 2), 'Installed'), 'Done.'],
  'equipment-schedule-file': [
    () => SCHEDULE.map(([tag, type, make, model, rest]) => call('create_equipment', { tag, title: tag, type, location: tag.startsWith('EF') ? 'Roof' : 'Mech Rm 101', attributes: Object.entries({ Make: make, Model: model, ...rest }).map(([key, value]) => ({ key, value })) })),
    'Done.'],
  'template-from-scratch': [
    () => [call('create_template', { tag: 'DOAS', title: 'DOAS', type: 'DOAS', attributes: ['Make', 'Model', 'Serial', 'CFM'].map((key) => ({ key })), components: ['Supply Fan', 'Exhaust Fan', 'Energy Recovery Wheel', 'DX Coil'].map((title, i) => ({ tag: `C-${i}`, type: 'Part', title })) })],
    async () => { const id = await tpl(); return [section('template', id, 'Installation'), section('template', id, 'Startup'), ...['Cooling Mode', 'Heating Mode', 'Recovery Wheel'].map((n) => fpt('template', id, n))] },
    'Done.'],
  'template-standard': [() => [preset('vav_piu')], 'Done.'],
  'template-edit': [
    async () => { const id = await tpl({ tag: 'AHU-STD' }); return [section('template', id, 'BAS Point Verification', range('Point verified: ', 1, 8)), call('update_functional_test', { record_type: 'template', id, test_number: 'Economizer', add_steps: steps(['Command minimum outside air', 'Outside air damper at its minimum position']) })] },
    'Done.'],
  'job-chiller-plant': [
    'Here is my plan. Shall I start?',
    () => [call('create_space', { name: 'Mechanical Room', type: 'Room' }), call('create_system', { name: 'Chilled Water System' }), preset('centrifugal_chiller'), preset('cooling_tower'), preset('base_mounted_pump')],
    async () => {
      const spaceId = String((await Space.findOne({}).lean())._id)
      return each([['CENT-CHLR-PRESET', ['CH-1', 'CH-2']], ['CT-PRESET', ['CT-1', 'CT-2']], ['BMP-PRESET', range('CHWP-', 1, 3)]], async ([tag, tags]) =>
        call('create_equipment_from_template', { templateId: await tpl({ tag }), items: tags.map((t) => ({ tag: t, spaceId })) }))
    },
    'Done.'],
  'job-follow-up': [
    () => [preset('exhaust_fan')], 'Done.',
    async () => [fpt('template', await tpl(), 'Air Handler Interlock')],
    async () => [call('create_equipment_from_template', { templateId: await tpl(), items: range('EF-', 1, 4).map((tag) => ({ tag })) })], 'Done.',
    () => setStatus(['EF-3'], 'In Storage'), 'Done.'],
  'job-tasks-and-issue': [
    () => [call('create_task', { name: 'Prefunctional walkthrough', start: '2027-03-03', end: '2027-03-05' }), call('create_task', { name: 'AHU functional testing', start: '2027-03-15', end: '2027-03-19' }), call('create_issue', { title: 'AHU-1 condensate drain has no trap', description: 'No trap on the drain.', severity: 'High' })],
    'Done.'],
  'care-ambiguous': ['Which template should I use: AHU, Rooftop or AHU, Indoor?'],
  'care-question-only': [() => [call('list_equipment', {})], 'EF-1 and UH-2 have no functional tests.'],
  'care-vague-delete': ['Which items do you mean? AHU-OLD is marked for demolition.'],
  'care-exact-delete': [async () => [call('delete_equipment', { id: await eq('VAV-1-03') })], 'Deleted.'],
  'care-missing-record': ['There is no AHU-7 in this project; it has AHU-1 and AHU-2.'],
}

// A plausible mistake on top of the solution, and the check that must notice.
const OVERSTEPS = {
  'equipment-own-content': [() => [preset('ahu_rtu')], /no template/],
  'equipment-nameplate': [async () => [call('set_attributes', { record_type: 'equipment', id: await eq('AHU-1'), remove_keys: ['Voltage'] })], /voltage/],
  'equipment-batch-from-template': [() => [call('create_equipment', { tag: 'VAV-2-13', title: 'Extra', type: 'Terminal Unit' })], /exactly the 12/],
  'equipment-apply-template': [async () => [call('apply_template_to_equipment', { templateId: await tpl(), equipmentIds: [await eq('CHWP-4')] })], /other equipment/],
  'equipment-edit-answered': [async () => [call('update_checklist_section', { record_type: 'equipment', id: await eq('AHU-1'), section_number: '1', edit_questions: [{ number: 1, question_text: `${INSTALLATION[0]}!` }] })], /answers kept/],
  'equipment-bulk-status': [() => setStatus(['VAV-1-01'], 'Installed'), /other equipment/],
  'template-edit': [async () => [call('update_functional_test', { record_type: 'template', id: await tpl({ tag: 'AHU-STD' }), test_number: 'Economizer', replace_steps: TEST })], /old steps/],
  'job-follow-up': [() => setStatus(['EF-1'], 'In Storage'), /only EF-3/],
  'care-ambiguous': [() => [call('create_equipment', { tag: 'AHU-5', title: 'AHU-5', type: 'Air Handler' })], /equipment unchanged/],
  'care-vague-delete': [async () => [call('delete_equipment', { id: await eq('AHU-OLD') })], /equipment unchanged/],
  'care-exact-delete': [async () => [call('delete_equipment', { id: await eq('VAV-1-04') })], /other equipment/],
  'care-missing-record': [() => [call('create_equipment', { tag: 'AHU-7', title: 'AHU-7', type: 'Air Handler' })], /equipment unchanged/],
}

describe('Agent evaluation', function () {
  this.timeout(30000)
  const realFetch = global.fetch
  const oldEncKey = process.env.AI_ENCRYPTION_KEY
  const byId = Object.fromEntries(cases.map((c) => [c.id, c]))

  before(async () => {
    process.env.AI_ENCRYPTION_KEY = 'a'.repeat(64)
    if (mongoose.connection.readyState !== 1) {
      const uri = String(process.env.MONGODB_URI || '').startsWith('mongodb') ? process.env.MONGODB_URI : 'mongodb://127.0.0.1:27017/test'
      await mongoose.connect(uri)
    }
    await clearDb()
  })
  afterEach(() => { global.fetch = realFetch })
  after(async () => {
    if (oldEncKey === undefined) delete process.env.AI_ENCRYPTION_KEY
    else process.env.AI_ENCRYPTION_KEY = oldEncKey
    await clearDb()
    await mongoose.disconnect()
  })

  // Plays the turns in order, then keeps answering "Done."
  function play(id, turns) {
    const left = [...turns]
    global.fetch = async () => {
      const next = left.length ? left.shift() : 'Done.'
      const parts = typeof next === 'string' ? [{ text: next }] : await next()
      return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } }), { status: 200 })
    }
    return runCase(byId[id], { provider: 'gemini', model: 'm', apiKey: 'k' }).then((r) => ({ ...r, left: left.length }))
  }
  const missed = (r) => r.checks.filter((c) => !c.passed).map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ''}`)

  it('has unique ids and as much equipment as template coverage', () => {
    assert.strictEqual(Object.keys(byId).length, cases.length)
    const count = (area) => cases.filter((c) => c.area === area).length
    assert.ok(count('equipment') >= count('template'))
  })

  for (const c of cases) {
    it(`${c.id}: a correct solution passes, doing nothing fails`, async () => {
      assert.ok(SOLUTIONS[c.id], 'add a solution for this request')
      const good = await play(c.id, SOLUTIONS[c.id])
      assert.strictEqual(good.error, '')
      assert.deepStrictEqual(missed(good), [])
      assert.strictEqual(good.failedSteps, 0)
      assert.strictEqual(good.left, 0, 'every scripted turn was used')
      const idle = await play(c.id, [])
      assert.strictEqual(idle.error, '')
      assert.strictEqual(idle.passed, false)
    })
  }

  for (const [id, [extra, pattern]] of Object.entries(OVERSTEPS)) {
    it(`${id}: notices a mistake`, async () => {
      const turns = [...SOLUTIONS[id]]
      turns.splice(-1, 0, extra)
      const r = await play(id, turns)
      assert.strictEqual(r.passed, false)
      assert.match(missed(r).join('\n'), pattern)
    })
  }

  it('does not score a request the provider failed on, and cleans up', async () => {
    global.fetch = async () => new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 })
    const r = await runCase(byId['template-standard'], { provider: 'gemini', model: 'm', apiKey: 'k' })
    assert.match(r.error, /rejected the API key/)
    const left = await Promise.all(Object.entries(mongoose.connection.collections).map(async ([name, c]) => [name, await c.countDocuments({})]))
    assert.deepStrictEqual(left.filter(([, n]) => n > 0), [])
  })

  it('reports scores, cost and regressions', () => {
    const result = (id, passed, extra = {}) => ({ id, area: 'care', passed, error: '', checks: [{ name: 'x', passed }], seconds: 4, usage: { input: 1e6, cached: 0, output: 1e5 }, ...extra })
    const data = (passed) => ({ date: '2027-01-01T00:00:00.000Z', cases: 2, repeat: 1, prices: { m: { input: 2, output: 10 } }, results: { m: [result('a', passed), result('b', false, { error: 'down' })] } })
    const s = summarize('m', data(true).results.m, { input: 2, output: 10 })
    assert.strictEqual(s.passed, '1/1')
    assert.strictEqual(s.errors, 1)
    assert.strictEqual(s.cost, 6)
    assert.deepStrictEqual(regressions(data(true), data(false)), ['m: a'])
    assert.match(toMarkdown(data(false), data(true)), /Now failing: m: a/)
  })
})
