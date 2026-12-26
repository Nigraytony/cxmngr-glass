// Pure unit tests for the shared template/equipment content operations
// (utils/agentContent.js) and the runner's pure helpers. No database needed.
const assert = require('assert')
const content = require('../utils/agentContent')

// Minimal stand-in for agentTools' normalizeFunctionalTest (sequence only).
function normalizeTest(t, i) {
  const rows = Array.isArray(t.rows) ? t.rows : []
  return {
    number: t.number != null ? t.number : i + 1,
    name: t.name || '',
    description: t.description || '',
    kind: t.kind || 'sequence',
    rows: rows.map((r) => ({ step: r.step || '', expected: r.expected || '', actual: r.actual || '', pass: null, notes: '' })),
  }
}

describe('agentContent — checklist sections', function () {
  it('adds a section with numbered questions in the UI shape', function () {
    const r = content.addChecklistSection([], { title: 'Installation', responsible: 'Mechanical', questions: ['Unit level', 'Filters installed', ''] })
    assert.strictEqual(r.checklists.length, 1)
    const sec = r.checklists[0]
    assert.strictEqual(sec.number, 1)
    assert.strictEqual(sec.responsible, 'Mechanical')
    assert.deepStrictEqual(sec.questions.map((q) => [q.number, q.question_text]), [[1, 'Unit level'], [2, 'Filters installed']])
    assert.ok(Array.isArray(sec.issues) && Array.isArray(sec.photos))
  })

  it('refuses a duplicate section title with a helpful message', function () {
    const { checklists } = content.addChecklistSection([], { title: 'Startup', questions: ['a'] })
    assert.throws(() => content.addChecklistSection(checklists, { title: 'startup', questions: ['b'] }), /already exists/)
  })

  it('updates questions while keeping recorded answers', function () {
    let { checklists } = content.addChecklistSection([], { title: 'Controls', questions: ['Sensor A', 'Sensor B', 'Sensor C'] })
    checklists[0].questions[0].answer = 'yes'
    checklists = content.updateChecklistSection(checklists, {
      section_number: '1',
      remove_question_numbers: [2],
      edit_questions: [{ number: 3, question_text: 'Sensor C calibrated' }],
      add_questions: ['Sensor D'],
    }).checklists
    const qs = checklists[0].questions
    assert.deepStrictEqual(qs.map((q) => q.question_text), ['Sensor A', 'Sensor C calibrated', 'Sensor D'])
    assert.deepStrictEqual(qs.map((q) => q.number), [1, 2, 3])
    assert.strictEqual(qs[0].answer, 'yes')
  })

  it('replace_questions keeps answers on unchanged text', function () {
    let { checklists } = content.addChecklistSection([], { title: 'S', questions: ['Keep me', 'Drop me'] })
    checklists[0].questions[0].answer = 'na'
    checklists = content.updateChecklistSection(checklists, { section_number: 'S', replace_questions: ['New one', 'keep me'] }).checklists
    assert.deepStrictEqual(checklists[0].questions.map((q) => [q.question_text, q.answer]), [['New one', null], ['Keep me', 'na']])
  })

  it('names the existing sections when a section is not found', function () {
    const { checklists } = content.addChecklistSection([], { title: 'Electrical', questions: ['x'] })
    assert.throws(() => content.removeChecklistSection(checklists, '9'), /1: Electrical/)
  })

  it('removes a section and renumbers the rest', function () {
    let list = content.addChecklistSection([], { title: 'A', questions: ['x'] }).checklists
    list = content.addChecklistSection(list, { title: 'B', questions: ['y'] }).checklists
    list = content.removeChecklistSection(list, '1').checklists
    assert.deepStrictEqual(list.map((s) => [s.number, s.title]), [[1, 'B']])
  })
})

describe('agentContent — functional tests', function () {
  it('adds tests with FPT-n numbering and maps steps to rows', function () {
    let r = content.addFunctionalTest([], { name: 'Cooling Mode', kind: 'sequence', steps: [{ step: 'Raise setpoint', expected: 'Valve opens' }] }, normalizeTest)
    assert.strictEqual(r.functionalTests[0].number, 'FPT-1')
    assert.strictEqual(r.functionalTests[0].rows[0].expected, 'Valve opens')
    r = content.addFunctionalTest(r.functionalTests, { name: 'Heating Mode', kind: 'sequence', steps: [{ step: 's' }] }, normalizeTest)
    assert.strictEqual(r.functionalTests[1].number, 'FPT-2')
    assert.deepStrictEqual(r.test, { number: 'FPT-2', name: 'Heating Mode', kind: 'sequence', steps: 1 })
  })

  it('appends and replaces steps on an existing test', function () {
    let list = content.addFunctionalTest([], { name: 'Economizer', kind: 'sequence', steps: [{ step: 'one' }] }, normalizeTest).functionalTests
    list = content.updateFunctionalTest(list, { test_number: 'FPT-1', add_steps: [{ step: 'two', expected: 'ok' }] }, normalizeTest).functionalTests
    assert.deepStrictEqual(list[0].rows.map((r) => r.step), ['one', 'two'])
    list = content.updateFunctionalTest(list, { test_number: 'economizer', replace_steps: [{ step: 'only' }] }, normalizeTest).functionalTests
    assert.deepStrictEqual(list[0].rows.map((r) => r.step), ['only'])
  })
})

describe('agentContent — components and attributes', function () {
  it('upserts components by tag, merging attributes, and assigns ids', function () {
    let r = content.upsertComponents([], [{ tag: 'SF-1', type: 'Fan', attributes: [{ key: 'HP', value: '10' }] }])
    assert.strictEqual(r.added, 1)
    assert.ok(r.components[0].id)
    r = content.upsertComponents(r.components, [{ tag: 'sf-1', attributes: [{ key: 'RPM', value: '1750' }] }, { tag: 'VFD-1', type: 'VFD' }])
    assert.strictEqual(r.updated, 1)
    assert.strictEqual(r.added, 1)
    assert.deepStrictEqual(r.components[0].attributes, { HP: '10', RPM: '1750' })
    const removed = content.removeComponents(r.components, ['VFD-1'])
    assert.strictEqual(removed.removed, 1)
  })

  it('sets and removes attributes case-insensitively', function () {
    const out = content.setAttributes([{ key: 'Make', value: '' }, { key: 'Model', value: '' }], [{ key: 'make', value: 'Trane' }, { key: 'Voltage', value: '460' }], ['MODEL'])
    assert.deepStrictEqual(out, [{ key: 'Make', value: 'Trane' }, { key: 'Voltage', value: '460' }])
  })

  it('outlines a record compactly', function () {
    const rec = {
      attributes: [{ key: 'Make', value: 'Trane' }],
      components: [{ tag: 'SF-1', title: 'Supply Fan' }],
      checklists: content.addChecklistSection([], { title: 'A', questions: ['x', 'y'] }).checklists,
      functionalTests: [{ number: 'FPT-1', name: 'Cooling', kind: 'sequence', rows: [{ step: 'a' }] }],
    }
    const o = content.contentOutline(rec)
    assert.deepStrictEqual(o.attributes, ['Make=Trane'])
    assert.deepStrictEqual(o.checklistSections, [{ number: 1, title: 'A', questions: 2 }])
    assert.deepStrictEqual(o.functionalTests, [{ number: 'FPT-1', name: 'Cooling', kind: 'sequence', steps: 1 }])
  })
})

describe('agentRunner — pure helpers', function () {
  const { serialKey, deriveMood, finishReply } = require('../utils/agentRunner')
  const { requestOptions: claudeRequestOptions } = require('../utils/ai/claude')

  it('serialises edits to the same record and parallelises the rest', function () {
    assert.strictEqual(serialKey({ name: 'add_checklist_section', input: { id: 'a' } }, 0), 'id:a')
    assert.strictEqual(serialKey({ name: 'add_functional_test', input: { id: 'a' } }, 1), 'id:a')
    assert.strictEqual(serialKey({ name: 'get_equipment', input: { id: 'a' } }, 2), 'solo:2')
    assert.strictEqual(serialKey({ name: 'create_space', input: {} }, 3), 'solo:3')
  })

  it('derives the avatar mood from what happened', function () {
    const ok = { tool: 'create_space', success: true }
    const bad = { tool: 'create_space', success: false }
    assert.strictEqual(deriveMood('Done', [ok], null).mood, 'happy')
    assert.strictEqual(deriveMood('Hmm', [bad], null).mood, 'sad')
    assert.strictEqual(deriveMood('Mixed', [ok, bad], null).mood, 'surprised')
    assert.strictEqual(deriveMood('Which AHU?', [], null).mood, 'thinking')
    assert.strictEqual(deriveMood('Built', new Array(12).fill(ok), null).mood, 'celebrating')
    const tagged = deriveMood('All set [mood: happy]', [], null)
    assert.deepStrictEqual(tagged, { message: 'All set', mood: 'happy' })
  })

  it('says so when the step limit stopped the run', function () {
    const r = finishReply({ text: 'Added 3 sections.', ledger: [{ tool: 'add_checklist_section', success: true }], stopped: 'max_turns' })
    assert.match(r.message, /step limit/)
    assert.match(r.message, /continue/)
  })

  it('turns on adaptive thinking only for models that support it', function () {
    assert.deepStrictEqual(claudeRequestOptions('claude-opus-5-5').thinking, { type: 'adaptive' })
    assert.ok(claudeRequestOptions('claude-fable-5-2').output_config)
    assert.deepStrictEqual(claudeRequestOptions('claude-haiku-4-5'), {})
  })
})

describe('agent route — pure helpers', function () {
  const { groundAssistantContent } = require('../utils/agentRuns')._internals
  const { resolveModel } = require('../utils/ai')

  it('moves legacy and unset model ids to current defaults', function () {
    assert.strictEqual(resolveModel('claude', 'claude-sonnet-4-5'), 'claude-opus-5-6')
    assert.strictEqual(resolveModel('claude', 'claude-3-5-sonnet-20241022'), 'claude-opus-5-6')
    assert.strictEqual(resolveModel('claude', 'claude-fable-5-2'), 'claude-fable-5-2')
    assert.strictEqual(resolveModel('claude', 'claude-sonnet-4-6'), 'claude-sonnet-4-6')
    assert.strictEqual(resolveModel('gemini', 'gemini-1.5-flash'), 'gemini-3.8-flash')
  })

  it('replays record ids and failures from the tool ledger', function () {
    const text = groundAssistantContent({
      role: 'assistant',
      content: 'Created it.',
      toolResults: [
        { tool: 'create_template', name: 'AHU', id: 'abc123', success: true },
        { tool: 'add_functional_test', name: 'AHU', success: false, error: 'name is required.' },
      ],
    })
    assert.match(text, /\(id abc123\) ✓/)
    assert.match(text, /failed: name is required/)
  })
})
