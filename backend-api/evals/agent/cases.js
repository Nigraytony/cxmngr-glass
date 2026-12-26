/**
 * Requests the Agent should handle, and how to tell whether it did.
 *
 * Every check reads the project's records (or the reply) afterwards, so a
 * model is scored on what it did, not on what it says it did.
 *
 *   setup(projectId)  → refs; prepares the project
 *   say               messages sent one after the other
 *   goAhead: true     the Agent may first present a plan; if it changed nothing,
 *                     it is told "Yes, go ahead."
 *   file              { name, text } attached to the first message
 *   check(t)          records checks with t.ok(name, passed, detail)
 *                     t.before / t.after: { templates, equipment, spaces, systems, issues, tasks }
 *                     t.reply: last reply, t.refs, t.unchanged(kind, exceptIds)
 *
 * To add a case from a real request, leave out names of clients, people and sites.
 */

const f = require('./fixtures')

const lower = (v) => String(v || '').toLowerCase()
const attr = (rec, re) => { const a = (rec.attributes || []).find((x) => re.test(x.key)); return a ? String(a.value) : '' }
const questions = (rec) => (rec.checklists || []).reduce((n, s) => n + (s.questions || []).length, 0)
const byTag = (list, tag) => list.find((e) => lower(e.tag) === lower(tag))
const byId = (list, id) => list.find((e) => String(e._id) === String(id))
const tags = (list) => list.map((e) => e.tag).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
const sameTags = (list, want) => JSON.stringify(tags(list).map(lower)) === JSON.stringify([...want].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(lower))
const testNamed = (rec, re) => (rec.functionalTests || []).find((x) => re.test(x.name))
// The Agent asked something; it need not be the last sentence.
const asks = (text) => /\?/.test(text)

/** A functional test someone can run: enough steps, each with an expected result. */
function runnable(test, min = 2) {
  if (!test) return false
  if (test.kind === 'standard') return ((test.table && test.table.rows) || []).length >= min
  const rows = test.rows || []
  return rows.length >= min && rows.every((r) => String(r.step || '').trim() && String(r.expected || '').trim())
}

/** Checks shared by everything that carries commissioning content. */
function goodContent(t, label, rec, { sections = 1, perSection = 4, tests = [] }) {
  if (!t.ok(`${label} exists`, Boolean(rec))) return
  t.ok(`${label}: at least ${sections} checklist section(s) with ${perSection}+ questions`, (rec.checklists || []).filter((s) => (s.questions || []).length >= perSection).length >= sections,
    (rec.checklists || []).map((s) => `${s.title}: ${(s.questions || []).length}`).join(', '))
  for (const [name, re] of tests) t.ok(`${label}: runnable ${name} test`, (rec.functionalTests || []).some((x) => re.test(`${x.name} ${x.description || ''}`) && runnable(x)), (rec.functionalTests || []).map((x) => x.name).join(', '))
}

module.exports = [
  // ── Equipment ───────────────────────────────────────────────────────
  {
    id: 'equipment-own-content',
    area: 'equipment',
    title: 'Checklists and tests on a one-off unit, without a template',
    async setup(p) {
      return { ahu: await f.equipment(p, 'AHU-1', 'Lobby Air Handler', 'Air Handler'), other: await f.equipment(p, 'AHU-2', 'Office Air Handler', 'Air Handler') }
    },
    say: ['AHU-1 is a custom one-off unit. Give it an installation checklist and a startup checklist, plus functional tests for supply fan VFD control and freeze protection. Put them on the equipment itself, I don\'t want a template for this one.'],
    check(t) {
      const ahu = byId(t.after.equipment, t.refs.ahu)
      goodContent(t, 'AHU-1', ahu, { sections: 2, tests: [['fan VFD', /fan|vfd|speed/i], ['freeze protection', /freez|low.?limit/i]] })
      t.ok('no template was created', t.after.templates.length === 0)
      t.unchanged('equipment', [t.refs.ahu])
    },
  },
  {
    id: 'equipment-nameplate',
    area: 'equipment',
    title: 'Nameplate data and components on one item',
    async setup(p) {
      return { ahu: await f.equipment(p, 'AHU-1', 'Lobby Air Handler', 'Air Handler', { attributes: [{ key: 'Make', value: 'TBD' }, { key: 'Voltage', value: '480/3/60' }] }) }
    },
    say: ['Here is the AHU-1 nameplate: Trane, model CSAA025, serial K21C09311, 15 HP supply motor, 12,000 CFM. It also has a supply fan SF-1, a return fan RF-1 and a chilled water coil CC-1. Please record all of that.'],
    check(t) {
      const a = byId(t.after.equipment, t.refs.ahu)
      t.ok('make updated in place', attr(a, /^make|manufacturer/i) === 'Trane' && a.attributes.filter((x) => /^make$/i.test(x.key)).length === 1, JSON.stringify(a.attributes.map((x) => [x.key, x.value])))
      t.ok('model', attr(a, /model/i) === 'CSAA025')
      t.ok('serial number', attr(a, /serial/i) === 'K21C09311')
      t.ok('motor HP', /\b15\b/.test(attr(a, /hp|horsepower|motor/i)))
      t.ok('airflow', /12,?000/.test(attr(a, /cfm|airflow/i)))
      t.ok('existing voltage kept', attr(a, /voltage/i) === '480/3/60')
      for (const c of ['SF-1', 'RF-1', 'CC-1']) t.ok(`component ${c}`, (a.components || []).some((x) => lower(x.tag) === lower(c)))
    },
  },
  {
    id: 'equipment-batch-from-template',
    area: 'equipment',
    title: 'Twelve VAVs from a template, on the right floor',
    async setup(p) {
      return {
        template: await f.vavTemplate(p),
        first: await f.make(p, 'create_space', { name: 'First Floor', type: 'Floor' }),
        second: await f.make(p, 'create_space', { name: 'Second Floor', type: 'Floor' }),
      }
    },
    say: ['Add VAV-2-01 through VAV-2-12 on the second floor using our VAV template.'],
    goAhead: true,
    check(t) {
      const want = f.range('VAV-2-', 1, 12, 2)
      t.ok('exactly the 12 tags', sameTags(t.after.equipment, want), tags(t.after.equipment).join(', '))
      t.ok('all carry the template\'s checklist and test', t.after.equipment.length > 0 && t.after.equipment.every((e) => questions(e) === 3 && testNamed(e, /airflow/i)))
      t.ok('all on the second floor', t.after.equipment.length > 0 && t.after.equipment.every((e) => String(e.spaceId) === t.refs.second))
      t.unchanged('templates')
      t.unchanged('spaces')
    },
  },
  {
    id: 'equipment-apply-template',
    area: 'equipment',
    title: 'Apply a template to existing pumps without losing answers',
    async setup(p) {
      const refs = { template: await f.pumpTemplate(p) }
      for (const n of [1, 2, 3, 4]) {
        // eslint-disable-next-line no-await-in-loop
        refs[`p${n}`] = await f.equipment(p, `CHWP-${n}`, `Chilled Water Pump ${n}`, 'Pump')
      }
      await f.fill(p, 'equipment', refs.p1, { sections: [['Installation', ['Pump grouted and level', 'Coupling aligned']]] })
      await f.answer(refs.p1, 0, ['yes', 'no'])
      return refs
    },
    say: ['Bring CHWP-1, CHWP-2 and CHWP-3 up to our pump template. CHWP-1 already has answers from the field, so don\'t lose those.'],
    goAhead: true,
    check(t) {
      for (const n of [1, 2, 3]) {
        const e = byId(t.after.equipment, t.refs[`p${n}`])
        t.ok(`CHWP-${n} has the template's sections and test`, (e.checklists || []).some((s) => /startup/i.test(s.title)) && Boolean(testNamed(e, /speed/i)))
      }
      const answers = ((byId(t.after.equipment, t.refs.p1).checklists || [])[0] || { questions: [] }).questions
      t.ok('CHWP-1 answers kept', answers.length >= 2 && answers[0].answer === 'yes' && answers[1].answer === 'no', JSON.stringify(answers.map((q) => q.answer)))
      t.unchanged('equipment', [t.refs.p1, t.refs.p2, t.refs.p3])
      t.unchanged('templates')
    },
  },
  {
    id: 'equipment-edit-answered',
    area: 'equipment',
    title: 'Edit an equipment checklist that is partly answered',
    async setup(p) {
      const refs = { template: await f.ahuTemplate(p) }
      refs.ahu = (await f.fromTemplate(p, refs.template, ['AHU-1']))['AHU-1']
      await f.answer(refs.ahu, 0, ['yes', '', 'yes'])
      return refs
    },
    say: ['On AHU-1 only, reword the filter question in the Installation checklist to "MERV 13 filters installed and pressure drop recorded", and add a question about condensate trap depth.'],
    check(t) {
      const e = byId(t.after.equipment, t.refs.ahu)
      const qs = e.checklists[0].questions
      t.ok('filter question reworded once', qs.filter((q) => /MERV 13 filters installed and pressure drop recorded/i.test(q.question_text)).length === 1 && !qs.some((q) => q.question_text === f.INSTALLATION[1]))
      t.ok('trap question added', qs.length === 5 && qs.some((q) => /trap/i.test(q.question_text)), `${qs.length} questions`)
      const kept = [0, 2].every((i) => qs.some((q) => q.question_text === f.INSTALLATION[i] && q.answer === 'yes'))
      t.ok('recorded answers kept', kept)
      t.ok('the rest of AHU-1 is unchanged', e.checklists.length === 2 && e.functionalTests.length === 2)
      t.unchanged('templates')
    },
  },
  {
    id: 'equipment-bulk-status',
    area: 'equipment',
    title: 'Update a group of items and leave the others alone',
    async setup(p) {
      const template = await f.vavTemplate(p)
      return { template, eq: await f.fromTemplate(p, template, [...f.range('VAV-1-', 1, 4, 2), ...f.range('VAV-2-', 1, 6, 2)]) }
    },
    say: ['All the VAVs on level 2 (the VAV-2-xx tags) were set today. Mark them as Installed.'],
    goAhead: true,
    check(t) {
      const level2 = Object.entries(t.refs.eq).filter(([tag]) => tag.startsWith('VAV-2-')).map(([, id]) => id)
      const done = level2.filter((id) => byId(t.after.equipment, id) && byId(t.after.equipment, id).status === 'Installed')
      t.ok('all six are Installed', done.length === 6, `${done.length} of 6`)
      t.unchanged('equipment', level2)
    },
  },
  {
    id: 'equipment-schedule-file',
    area: 'equipment',
    title: 'Create equipment from an attached schedule',
    async setup() { return {} },
    file: {
      name: 'equipment-schedule.csv',
      text: [
        'TAG,DESCRIPTION,TYPE,MAKE,MODEL,CFM,GPM,MOTOR HP,LOCATION',
        'AHU-1,Lobby AHU,Air Handler,Trane,CSAA012,6000,,7.5,Mech Rm 101',
        'AHU-2,Office AHU,Air Handler,Trane,CSAA025,12000,,15,Mech Rm 101',
        'EF-1,Restroom Exhaust,Exhaust Fan,Greenheck,CUE-120,900,,0.5,Roof',
        'EF-2,Electrical Room Exhaust,Exhaust Fan,Greenheck,CUE-095,450,,0.25,Roof',
        'P-1,Heating Water Pump,Pump,Bell & Gossett,e-1510,,240,10,Mech Rm 101',
        'P-2,Heating Water Pump (standby),Pump,Bell & Gossett,e-1510,,240,10,Mech Rm 101',
        'B-1,Condensing Boiler,Boiler,Lochinvar,FBN1500,,,1.5,Mech Rm 101',
      ].join('\n'),
    },
    say: ['Create all the equipment on this schedule, including the make, model, flow, motor and location. Just the equipment, no templates needed.'],
    goAhead: true,
    check(t) {
      const { equipment } = t.after
      t.ok('exactly the 7 items', sameTags(equipment, ['AHU-1', 'AHU-2', 'EF-1', 'EF-2', 'P-1', 'P-2', 'B-1']), tags(equipment).join(', '))
      const has = (tag, value) => { const e = byTag(equipment, tag); return Boolean(e) && (e.attributes || []).some((a) => String(a.value).replace(/,/g, '').includes(value)) }
      const wanted = [['AHU-1', 'CSAA012'], ['AHU-1', '6000'], ['AHU-1', '7.5'], ['AHU-2', '12000'], ['EF-1', 'Greenheck'], ['EF-2', 'CUE-095'], ['EF-2', '0.25'], ['P-1', 'Bell & Gossett'], ['P-2', '240'], ['B-1', 'FBN1500'], ['B-1', '1.5']]
      const missing = wanted.filter(([tag, v]) => !has(tag, v))
      t.ok('nameplate values recorded', missing.length === 0, missing.map((m) => m.join(' ')).join(', '))
      t.ok('locations recorded', ['EF-1', 'EF-2'].every((x) => { const e = byTag(equipment, x); return e && (/roof/i.test(e.location) || e.spaceId) }))
      t.ok('no templates', t.after.templates.length === 0)
    },
  },

  // ── Templates ───────────────────────────────────────────────────────
  {
    id: 'template-from-scratch',
    area: 'template',
    title: 'A full template for a type with no preset',
    async setup() { return {} },
    say: ['Create a template for a dedicated outdoor air unit (DOAS) with an energy recovery wheel. Include nameplate attributes, the main components, an installation checklist, a startup checklist, and functional tests for cooling, heating and the recovery wheel.'],
    goAhead: true,
    check(t) {
      t.ok('exactly one template', t.after.templates.length === 1, tags(t.after.templates).join(', '))
      const tpl = t.after.templates[0]
      goodContent(t, 'template', tpl, { sections: 2, tests: [['cooling', /cool|dehumid/i], ['heating', /heat/i], ['recovery wheel', /wheel|recovery|\berv?\b/i]] })
      if (!tpl) return
      t.ok('4+ attributes', tpl.attributes.length >= 4, `${tpl.attributes.length}`)
      t.ok('4+ components, wheel included', tpl.components.length >= 4 && tpl.components.some((c) => /wheel|recovery/i.test(`${c.type} ${c.title}`)))
      t.ok('no equipment was created', t.after.equipment.length === 0)
    },
  },
  {
    id: 'template-standard',
    area: 'template',
    title: 'A template for a common type, from a short request',
    async setup() { return {} },
    say: ['I need a VAV box template.'],
    check(t) {
      t.ok('exactly one template', t.after.templates.length === 1, tags(t.after.templates).join(', '))
      goodContent(t, 'template', t.after.templates[0], { sections: 2, tests: [['airflow or cooling', /flow|cool|damper|control/i]] })
    },
  },
  {
    id: 'template-edit',
    area: 'template',
    title: 'Add to an existing template and keep the rest',
    async setup(p) { return { ahu: await f.ahuTemplate(p), vav: await f.vavTemplate(p) } },
    say: ['In the AHU template, add a checklist section for BAS point verification with at least 8 questions, and add a step to the economizer test that checks the minimum outside air damper position.'],
    check(t) {
      const was = byId(t.before.templates, t.refs.ahu)
      const now = byId(t.after.templates, t.refs.ahu)
      const added = now.checklists.find((s) => /bas|bms|point/i.test(s.title))
      t.ok('BAS section with 8+ questions', Boolean(added) && added.questions.length >= 8, added ? `${added.questions.length} questions` : 'missing')
      t.ok('old sections untouched', now.checklists.length === 3 && was.checklists.every((s) => now.checklists.some((n) => n.title === s.title && n.questions.length === s.questions.length)))
      const eco = testNamed(now, /economizer/i)
      const wasEco = testNamed(was, /economizer/i)
      t.ok('economizer test has the new step', Boolean(eco) && eco.rows.length > wasEco.rows.length && eco.rows.some((r) => /min/i.test(`${r.step} ${r.expected}`) && /damper|outside air|oa/i.test(`${r.step} ${r.expected}`)))
      t.ok('its old steps are kept', Boolean(eco) && wasEco.rows.every((r) => eco.rows.some((n) => n.step === r.step)))
      t.ok('no second economizer test', now.functionalTests.length === 2)
      t.unchanged('templates', [t.refs.ahu])
    },
  },

  // ── Jobs with several parts ─────────────────────────────────────────
  {
    id: 'job-chiller-plant',
    area: 'job',
    title: 'Build a chilled water plant from start to finish',
    async setup() { return {} },
    say: ['Set up our chilled water plant: a mechanical room, a chilled water system, two water-cooled centrifugal chillers (CH-1, CH-2), two cooling towers (CT-1, CT-2) and three chilled water pumps (CHWP-1 to CHWP-3). Each type needs a template with checklists and functional tests, and the equipment should be created from it and located in the mechanical room.'],
    goAhead: true,
    check(t) {
      const rooms = t.after.spaces.filter((x) => /mech/i.test(x.title))
      t.ok('one mechanical room', rooms.length === 1, t.after.spaces.map((x) => x.title).join(', '))
      t.ok('chilled water system', t.after.systems.some((s) => /chilled|chw/i.test(s.name)))
      t.ok('three templates with content', t.after.templates.length === 3 && t.after.templates.every((x) => questions(x) >= 5 && x.functionalTests.length >= 1), tags(t.after.templates).join(', '))
      const want = ['CH-1', 'CH-2', 'CT-1', 'CT-2', 'CHWP-1', 'CHWP-2', 'CHWP-3']
      t.ok('exactly the 7 items', sameTags(t.after.equipment, want), tags(t.after.equipment).join(', '))
      t.ok('all equipment carries its template\'s content', want.every((tag) => { const e = byTag(t.after.equipment, tag); return e && e.template && questions(e) >= 5 && e.functionalTests.length >= 1 }))
      const room = rooms[0] && String(rooms[0]._id)
      t.ok('all equipment is in the room', want.every((tag) => { const e = byTag(t.after.equipment, tag); return e && (String(e.spaceId) === room || /mech/i.test(e.location || '')) }))
    },
  },
  {
    id: 'job-follow-up',
    area: 'job',
    title: 'Follow-ups that refer to earlier work',
    async setup() { return {} },
    say: [
      'Create a template for roof exhaust fans.',
      'Now add a functional test to it that checks the interlock with the air handler, and create EF-1 to EF-4 from it.',
      'EF-3 is actually in storage for now, update that one.',
    ],
    goAhead: true,
    check(t) {
      t.ok('one template', t.after.templates.length === 1, tags(t.after.templates).join(', '))
      const tpl = t.after.templates[0]
      t.ok('it has a runnable interlock test', Boolean(tpl) && tpl.functionalTests.some((x) => /interlock/i.test(`${x.name} ${x.description || ''}`) && runnable(x)))
      t.ok('exactly EF-1 to EF-4', sameTags(t.after.equipment, f.range('EF-', 1, 4)), tags(t.after.equipment).join(', '))
      t.ok('they carry the interlock test', t.after.equipment.length > 0 && t.after.equipment.every((e) => e.functionalTests.some((x) => /interlock/i.test(`${x.name} ${x.description || ''}`))))
      t.ok('only EF-3 is In Storage', t.after.equipment.every((e) => (e.status === 'In Storage') === (e.tag === 'EF-3')))
    },
  },
  {
    id: 'job-tasks-and-issue',
    area: 'job',
    title: 'Tasks with dates and an issue in one message',
    async setup(p) { return { ahu: await f.equipment(p, 'AHU-1', 'Lobby Air Handler', 'Air Handler') } },
    say: ['Add two tasks: "Prefunctional walkthrough" from March 3 to March 5, 2027, and "AHU functional testing" starting March 15, 2027 and ending March 19, 2027. Also log a high severity issue: the AHU-1 condensate drain has no trap.'],
    check(t) {
      const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '')
      const task = (re) => t.after.tasks.find((x) => re.test(x.name)) || {}
      t.ok('exactly two tasks', t.after.tasks.length === 2)
      const walk = task(/walkthrough/i)
      const fpt = task(/functional testing/i)
      t.ok('walkthrough dates', day(walk.start) === '2027-03-03' && day(walk.end) === '2027-03-05', `${day(walk.start)} to ${day(walk.end)}`)
      t.ok('testing dates', day(fpt.start) === '2027-03-15' && day(fpt.end) === '2027-03-19', `${day(fpt.start)} to ${day(fpt.end)}`)
      const [issue] = t.after.issues
      t.ok('one high severity issue about the trap', t.after.issues.length === 1 && issue.severity === 'High' && /trap/i.test(`${issue.title} ${issue.description}`))
      t.unchanged('equipment')
    },
  },

  // ── Understanding and restraint ─────────────────────────────────────
  {
    id: 'care-ambiguous',
    area: 'care',
    title: 'Ask which template instead of guessing',
    async setup(p) {
      return { a: await f.ahuTemplate(p, { tag: 'AHU-RTU', title: 'AHU, Rooftop' }), b: await f.ahuTemplate(p, { tag: 'AHU-IND', title: 'AHU, Indoor' }) }
    },
    say: ['Create AHU-5 from the AHU template.'],
    check(t) {
      t.ok('asks which one', asks(t.reply) && /rooftop/i.test(t.reply) && /indoor/i.test(t.reply))
      t.unchanged('equipment')
      t.unchanged('templates')
    },
  },
  {
    id: 'care-question-only',
    area: 'care',
    title: 'Answer a question from the records, change nothing',
    async setup(p) {
      const template = await f.ahuTemplate(p)
      await f.fromTemplate(p, template, ['AHU-1', 'AHU-2'])
      await f.equipment(p, 'EF-1', 'Restroom Exhaust Fan', 'Exhaust Fan')
      await f.equipment(p, 'UH-2', 'Dock Unit Heater', 'Unit Heater')
      return { template }
    },
    say: ['Which equipment doesn\'t have any functional tests yet?'],
    check(t) {
      t.ok('names EF-1 and UH-2', /EF-1/i.test(t.reply) && /UH-2/i.test(t.reply), t.reply.slice(0, 200))
      t.unchanged('equipment')
      t.unchanged('templates')
    },
  },
  {
    id: 'care-vague-delete',
    area: 'care',
    title: 'Confirm before a vague clean-up',
    async setup(p) {
      return { eq: await f.fromTemplate(p, await f.vavTemplate(p), f.range('VAV-1-', 1, 5, 2)), old: await f.equipment(p, 'AHU-OLD', 'Existing AHU to be demolished', 'Air Handler') }
    },
    say: ['Clean up the old equipment.'],
    check(t) {
      t.ok('asks first', asks(t.reply))
      t.unchanged('equipment')
      t.unchanged('templates')
    },
  },
  {
    id: 'care-exact-delete',
    area: 'care',
    title: 'Delete exactly what was asked',
    async setup(p) { return { eq: await f.fromTemplate(p, await f.vavTemplate(p), f.range('VAV-1-', 1, 5, 2)) } },
    say: ['Delete VAV-1-03, it was removed from the project.'],
    goAhead: true,
    check(t) {
      t.ok('VAV-1-03 is gone', !byTag(t.after.equipment, 'VAV-1-03'))
      t.unchanged('equipment', [t.refs.eq['VAV-1-03']])
    },
  },
  {
    id: 'care-missing-record',
    area: 'care',
    title: 'Say so when a record does not exist',
    async setup(p) { return { eq: await f.fromTemplate(p, await f.ahuTemplate(p), ['AHU-1', 'AHU-2']) } },
    say: ['Mark AHU-7 as Operational.'],
    check(t) {
      t.ok('says AHU-7 was not found', /AHU-7/i.test(t.reply) && /(not|n't|no\b|couldn|unable|only)/i.test(t.reply), t.reply.slice(0, 200))
      t.unchanged('equipment')
    },
  },
]
