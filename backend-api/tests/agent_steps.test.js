const assert = require('assert')
const { buildStep, stepsForStorage, stepsFromStorage } = require('../utils/agentSteps')

const ID = '64b000000000000000000001'

describe('agent steps', function () {
  it('names the section and record a content step changed', function () {
    const s = buildStep('update_checklist_section', {
      success: true, recordType: 'equipment', record: { _id: ID, tag: 'AHU-2', title: 'Air Handler' },
      change: { updatedSection: { number: 1, title: 'Mechanical Installation', questions: 10 } },
    }, { record_type: 'equipment', id: ID })
    assert.strictEqual(s.kind, 'change')
    assert.strictEqual(s.detail, 'Mechanical Installation (10 questions)')
    assert.deepStrictEqual(s.targets, [{ id: ID, name: 'AHU-2', link: `/app/equipment/${ID}` }])
  })

  it('lists every record a batch created and says what it skipped', function () {
    const s = buildStep('create_equipment_from_template', {
      success: true, name: '2 from AHU', count: 2,
      records: [{ _id: 'a1', tag: 'AHU-6' }, { _id: 'a2', tag: 'AHU-7' }],
      skipped: [{ tag: 'AHU-5', reason: 'tag already exists' }],
    }, {})
    assert.deepStrictEqual(s.targets.map((t) => t.name), ['AHU-6', 'AHU-7'])
    assert.match(s.detail, /skipped AHU-5/)
  })

  it('marks lookups as reads and does not list their records as targets', function () {
    const s = buildStep('list_equipment', { success: true, count: 7, records: [{ _id: 'a1', tag: 'AHU-1' }] }, {})
    assert.strictEqual(s.kind, 'read')
    assert.strictEqual(s.count, 7)
    assert.strictEqual(s.name, '')
    assert.deepStrictEqual(s.targets, [])
  })

  it('does not link to a deleted record', function () {
    const s = buildStep('delete_task', { success: true, deleted: true, name: 'Walkthrough', id: ID }, { id: ID })
    assert.deepStrictEqual(s.targets, [{ id: ID, name: 'Walkthrough', link: null }])
  })

  it('keeps the error and what was asked for on a failure', function () {
    const s = buildStep('create_task', { success: false, error: 'name is required' }, { title: 'Walkthrough' })
    assert.strictEqual(s.success, false)
    assert.strictEqual(s.error, 'name is required')
    assert.strictEqual(s.name, 'Walkthrough')
  })

  it('says which fields an update changed', function () {
    const s = buildStep('update_equipment', { success: true, record: { _id: ID, tag: 'AHU-1' } }, { id: ID, status: 'x', spaceId: 'y' })
    assert.strictEqual(s.detail, 'status, space id')
  })

  it('survives a round trip through history, links included', function () {
    const s = buildStep('create_equipment', { success: true, record: { _id: ID, tag: 'AHU-1' } }, { tag: 'AHU-1' })
    assert.deepStrictEqual(stepsFromStorage(stepsForStorage([s])), [s])
  })

  it('drops the name "false" saved with older lookups', function () {
    const [s] = stepsFromStorage([{ tool: 'list_equipment', name: 'false', success: true, count: 7, targets: [] }])
    assert.strictEqual(s.name, '')
    assert.strictEqual(s.count, 7)
  })

  it('reads history saved before steps had targets', function () {
    const [s] = stepsFromStorage([{ tool: 'create_task', name: 'Old task', id: ID, success: true, error: '' }])
    assert.deepStrictEqual(s.targets, [{ id: ID, name: 'Old task', link: `/app/tasks/${ID}` }])
    assert.strictEqual(s.label, 'Created task')
  })
})
