/**
 * Starting points for the test projects, built with the Agent's own tools so
 * the records look exactly like real ones.
 */

const Equipment = require('../../models/equipment')
const { executeTool } = require('../../utils/agentTools')

async function tool(projectId, name, input) {
  const r = await executeTool(name, input, { projectId })
  if (!r.success) throw new Error(`fixture ${name}: ${r.error}`)
  return r
}

async function make(projectId, name, input) {
  return String((await tool(projectId, name, input)).record._id)
}

const steps = (...pairs) => pairs.map(([step, expected]) => ({ step, expected }))

async function fill(projectId, record_type, id, { sections = [], tests = [] }) {
  for (const [title, questions] of sections) {
    // eslint-disable-next-line no-await-in-loop
    await tool(projectId, 'add_checklist_section', { record_type, id, title, questions })
  }
  for (const [name, list] of tests) {
    // eslint-disable-next-line no-await-in-loop
    await tool(projectId, 'add_functional_test', { record_type, id, name, kind: 'sequence', steps: list })
  }
  return id
}

const INSTALLATION = ['Unit installed level and secured', 'Filters clean and installed', 'Service clearances maintained', 'Nameplate matches the approved submittal']

const AHU = {
  tag: 'AHU-STD', title: 'Air Handling Unit', type: 'Air Handler', system: 'HVAC',
  attributes: ['Make', 'Model', 'Serial Number', 'Design Airflow (CFM)', 'Motor HP'].map((key) => ({ key })),
  components: [{ tag: 'SF', type: 'Fan', title: 'Supply Fan' }, { tag: 'CC', type: 'Coil', title: 'Cooling Coil' }],
}
const AHU_CONTENT = {
  sections: [['Installation', INSTALLATION], ['Startup', ['Fan rotation verified', 'Belts aligned and tensioned', 'Vibration within limits']]],
  tests: [
    ['Cooling Mode', steps(['Raise zone temperature 5°F above setpoint', 'Chilled water valve modulates open'], ['Restore setpoint', 'Valve closes'])],
    ['Economizer', steps(['Simulate 55°F outside air', 'Outside air damper opens to 100%'], ['Simulate 80°F outside air', 'Economizer is disabled'])],
  ],
}
const VAV = {
  tag: 'VAV-STD', title: 'VAV Terminal Unit', type: 'Terminal Unit', system: 'HVAC',
  attributes: ['Make', 'Model', 'Max CFM', 'Min CFM'].map((key) => ({ key })),
}
const VAV_CONTENT = {
  sections: [['Installation', ['Box hung independently of ductwork', 'Inlet duct straight for 3 diameters', 'Controller powered and addressed']]],
  tests: [['Airflow Control', steps(['Command maximum cooling', 'Airflow within 10% of maximum'], ['Command minimum', 'Airflow within 10% of minimum'])]],
}
const PUMP = {
  tag: 'PUMP-STD', title: 'Base-Mounted Pump', type: 'Pump', system: 'HVAC',
  attributes: ['Make', 'Model', 'GPM', 'Head (ft)', 'Motor HP'].map((key) => ({ key })),
  components: [{ tag: 'VFD', type: 'VFD', title: 'Variable Frequency Drive' }],
}
const PUMP_CONTENT = {
  sections: [
    ['Installation', ['Pump grouted and level', 'Coupling aligned', 'Strainer installed and clean']],
    ['Startup', ['Rotation verified', 'Seals free of leaks']],
  ],
  tests: [['Speed Control', steps(['Command 100% speed', 'Pump reaches design flow'], ['Reduce differential pressure setpoint', 'VFD slows down'])]],
}

async function template(projectId, base, contentOf, over = {}) {
  return fill(projectId, 'template', await make(projectId, 'create_template', { ...base, ...over }), contentOf)
}

const ahuTemplate = (projectId, over) => template(projectId, AHU, AHU_CONTENT, over)
const vavTemplate = (projectId, over) => template(projectId, VAV, VAV_CONTENT, over)
const pumpTemplate = (projectId, over) => template(projectId, PUMP, PUMP_CONTENT, over)

function equipment(projectId, tag, title, type, extra = {}) {
  return make(projectId, 'create_equipment', { tag, title, type, system: 'HVAC', ...extra })
}

async function fromTemplate(projectId, templateId, tags) {
  const r = await tool(projectId, 'create_equipment_from_template', { templateId, items: tags.map((tag) => ({ tag })) })
  return Object.fromEntries(r.records.map((x) => [x.tag, String(x._id)]))
}

/** Record answers the way the field team does. */
async function answer(id, section, answers) {
  const set = {}
  answers.forEach((a, i) => { if (a) set[`checklists.${section}.questions.${i}.answer`] = a })
  await Equipment.updateOne({ _id: id }, { $set: set })
}

const range = (prefix, from, to, width = 0) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${String(from + i).padStart(width, '0')}`)

module.exports = { tool, make, fill, steps, ahuTemplate, vavTemplate, pumpTemplate, equipment, fromTemplate, answer, range, INSTALLATION }
