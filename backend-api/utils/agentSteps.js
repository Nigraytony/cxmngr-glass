/**
 * The record of one agent step, as the chat shows it and as history stores it:
 * what ran, which records it touched and what changed on them.
 */

const { getToolLabel, getRecordName } = require('./agentTools')

const MAX_STORED_STEPS = 300
const MAX_TARGETS = 50

const RECORD_PATHS = {
  task: 'tasks',
  activity: 'activities',
  equipment: 'equipment',
  issue: 'issues',
  space: 'spaces',
  template: 'templates',
  system: 'systems',
}

const MUTATION_PREFIXES = ['create_', 'update_', 'delete_', 'add_', 'remove_', 'upsert_', 'set_', 'apply_']
function isMutation(name) {
  return MUTATION_PREFIXES.some((p) => String(name || '').startsWith(p))
}

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v))
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** Which kind of record a step worked on, e.g. "equipment". */
function recordTypeOf(toolName, result, input) {
  const given = asString((result && result.recordType) || (input && input.record_type)).toLowerCase()
  if (RECORD_PATHS[given]) return given
  const tool = asString(toolName)
  if (tool === 'create_equipment_from_template' || tool === 'apply_template_to_equipment') return 'equipment'
  const module = tool.replace(/^(create|update|delete|get)_/, '').replace(/_from_preset$/, '')
  return RECORD_PATHS[module] ? module : ''
}

// Equipment is known by its tag in the field; everything else by its title.
function targetName(recordType, record) {
  if (recordType === 'equipment' && record && record.tag) return asString(record.tag)
  return asString(getRecordName(record))
}

function stepTargets(toolName, recordType, result, input) {
  if (!recordType) return []
  if (!result || !result.success) {
    const id = asString(input && input.id)
    return id ? [{ id, name: '' }] : []
  }
  if (result.deleted) return [{ id: asString(result.id || (input && input.id)), name: asString(result.name) }]
  if (result.record && result.record._id) {
    return [{ id: String(result.record._id), name: targetName(recordType, result.record) }]
  }
  if (isMutation(toolName) && Array.isArray(result.records)) {
    return result.records
      .filter((r) => r && r._id)
      .slice(0, MAX_TARGETS)
      .map((r) => ({ id: String(r._id), name: targetName(recordType, r) }))
  }
  return []
}

const NOT_FIELDS = new Set(['id', 'record_type', 'projectId'])

/** One short phrase saying what the step changed (or read). */
function stepDetail(toolName, result, input) {
  if (!result || !result.success) return ''
  const c = result.change || {}
  const section = c.addedSection || c.updatedSection
  if (section) return `${section.title} (${plural(section.questions || 0, 'question')})`
  if (c.removedSection) return asString(c.removedSection.title)
  const test = c.addedTest || c.updatedTest || c.removedTest
  if (test) return asString(test.name)
  if (c.componentsAdded !== undefined) {
    return [
      c.componentsAdded ? `${c.componentsAdded} added` : '',
      c.componentsUpdated ? `${c.componentsUpdated} updated` : '',
    ].filter(Boolean).join(', ')
  }
  if (c.componentsRemoved !== undefined) return `${c.componentsRemoved} removed`
  if (toolName === 'get_checklist_section') return asString(result.section && result.section.title)
  if (toolName === 'get_functional_test') return asString(result.test && result.test.name)
  if (toolName === 'set_attributes') {
    const keys = ((input && input.attributes) || []).map((a) => asString(a && a.key)).filter(Boolean)
    const removed = ((input && input.remove_keys) || []).map(asString).filter(Boolean)
    return [keys.join(', '), removed.length ? `removed ${removed.join(', ')}` : ''].filter(Boolean).join('; ')
  }
  if (Array.isArray(result.skipped) && result.skipped.length) {
    return `skipped ${result.skipped.map((s) => s.tag).join(', ')} (already in the project)`
  }
  if (Array.isArray(result.notFound) && result.notFound.length) return `${result.notFound.length} not found`
  if (String(toolName).startsWith('update_')) {
    return Object.keys(input || {})
      .filter((k) => !NOT_FIELDS.has(k))
      .map((k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase())
      .join(', ')
  }
  return ''
}

/** Add what the chat needs to a stored or freshly run step. */
function presentStep(step) {
  const path = RECORD_PATHS[step.recordType]
  return {
    tool: step.tool,
    label: getToolLabel(step.tool),
    kind: isMutation(step.tool) ? 'change' : 'read',
    success: Boolean(step.success),
    recordType: step.recordType || '',
    detail: step.detail || '',
    name: step.name || '',
    count: step.count == null ? null : step.count,
    error: step.error || '',
    targets: (step.targets || []).map((t) => ({
      id: t.id,
      name: t.name,
      link: path && t.id && !String(step.tool).startsWith('delete_') ? `/app/${path}/${t.id}` : null,
    })),
  }
}

function buildStep(toolName, result, input) {
  const recordType = recordTypeOf(toolName, result, input)
  const targets = stepTargets(toolName, recordType, result, input)
  const success = Boolean(result && result.success)
  const asked = input ? (input.title || input.tag || input.name) : ''
  return presentStep({
    tool: toolName,
    success,
    recordType,
    targets,
    detail: stepDetail(toolName, result, input),
    name: success
      ? asString((result && result.name) || (targets.length === 1 ? targets[0].name : ''))
      : asString(asked).slice(0, 120),
    count: result && result.count != null ? result.count : null,
    error: success ? '' : asString((result && result.error) || 'Tool failed'),
  })
}

function stepsForStorage(steps) {
  return (steps || []).slice(0, MAX_STORED_STEPS).map((s) => ({
    tool: asString(s && s.tool),
    name: asString(s && s.name),
    id: asString(s && s.targets && s.targets.length === 1 ? s.targets[0].id : ''),
    success: Boolean(s && s.success),
    error: asString(s && s.error).slice(0, 200),
    recordType: asString(s && s.recordType),
    detail: asString(s && s.detail).slice(0, 300),
    count: s && s.count != null ? s.count : null,
    targets: ((s && s.targets) || []).map((t) => ({ id: asString(t.id), name: asString(t.name) })),
  }))
}

/** Steps saved with a reply, ready for the chat. Handles rows saved before targets existed. */
function stepsFromStorage(stored) {
  return (stored || []).map((s) => presentStep({
    ...s,
    // Lookups were once saved with the name "false".
    name: s.name === 'false' ? '' : s.name,
    recordType: s.recordType || recordTypeOf(s.tool),
    targets: s.targets && s.targets.length ? s.targets : (s.id ? [{ id: s.id, name: s.name || '' }] : []),
  }))
}

module.exports = { isMutation, buildStep, stepsForStorage, stepsFromStorage }
