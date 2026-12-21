/**
 * Commissioning-content operations shared by Templates and Equipment.
 *
 * Templates and Equipment store the same four kinds of content: attributes,
 * components, checklist sections (with questions) and functional tests. The
 * agent edits that content in small steps — "add one checklist section",
 * "add one functional test", "upsert these components" — instead of
 * rewriting a whole record in one huge tool call. A single large call was the
 * main reason the agent stalled: it hit the output-token ceiling, the call was
 * discarded, and the model started over.
 *
 * Every function here is pure: it takes the current arrays from a record and
 * returns new arrays (or throws ContentError with a message the model can act
 * on). The executor in agentTools.js loads the record, applies one operation,
 * and saves the result.
 *
 * Shapes match what the UI panels read and write:
 *  - ChecklistPanel.vue:       { number, title, type, system, status, is_complete,
 *                                responsible, notes, questions: [...], documents,
 *                                photos, issues, settings, meta }
 *    question:                 { number, question_text, answer, cx_answer, ... }
 *  - FunctionalTestsPanel.vue: see normalizeFunctionalTest in agentTools.js
 *  - ComponentsPanel.vue:      { id, tag, type, title, status, notes, attributes: {} }
 */

const crypto = require('crypto')

class ContentError extends Error {}

function str(v, max) {
  return String(v == null ? '' : v).slice(0, max)
}

function norm(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ')
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v))
}

function asArray(v) {
  return Array.isArray(v) ? v : []
}

// ---------------------------------------------------------------------------
// Attributes — [{ key, value }]
// ---------------------------------------------------------------------------

// Upsert by case-insensitive key; keys not mentioned are left alone. Keys in
// `removeKeys` are dropped. Existing key casing is preserved on update.
function setAttributes(existing, incoming, removeKeys) {
  const out = asArray(existing).map((a) => ({ key: str(a && a.key, 80), value: str(a && a.value, 500) }))
  for (const a of asArray(incoming)) {
    if (!a || typeof a !== 'object') continue
    const key = str(a.key, 80).trim()
    if (!key) continue
    const value = str(a.value == null ? '' : a.value, 500)
    const idx = out.findIndex((e) => norm(e.key) === norm(key))
    if (idx >= 0) out[idx] = { key: out[idx].key, value }
    else out.push({ key, value })
  }
  const drop = new Set(asArray(removeKeys).map(norm))
  return drop.size ? out.filter((a) => !drop.has(norm(a.key))) : out
}

// ---------------------------------------------------------------------------
// Components — [{ id, tag, type, title, status, notes, attributes: {} }]
// ---------------------------------------------------------------------------

function attrsToObject(attrs) {
  if (!attrs) return {}
  if (Array.isArray(attrs)) {
    const out = {}
    for (const a of attrs) {
      const k = str(a && (a.key != null ? a.key : a.title), 80).trim()
      if (k) out[k] = str(a.value == null ? '' : a.value, 500)
    }
    return out
  }
  if (typeof attrs === 'object') return { ...attrs }
  return {}
}

function componentKey(c) {
  return norm(c && c.tag) || norm(c && c.title)
}

// Upsert components matched by tag (falling back to title). Fields not given
// are kept; component attributes are merged by key.
function upsertComponents(existing, incoming) {
  const out = asArray(existing).map((c) => clone(c))
  let added = 0
  let updated = 0
  for (const raw of asArray(incoming)) {
    if (!raw || typeof raw !== 'object') continue
    const key = componentKey(raw)
    if (!key && !norm(raw.type)) continue
    const idx = key ? out.findIndex((c) => componentKey(c) === key) : -1
    const now = new Date().toISOString()
    if (idx >= 0) {
      const cur = out[idx]
      if (raw.tag != null) cur.tag = str(raw.tag, 80)
      if (raw.type != null) cur.type = str(raw.type, 120)
      if (raw.title != null) cur.title = str(raw.title, 160)
      if (raw.status != null) cur.status = str(raw.status, 60)
      if (raw.notes != null) cur.notes = str(raw.notes, 2000)
      if (raw.attributes != null) cur.attributes = { ...attrsToObject(cur.attributes), ...attrsToObject(raw.attributes) }
      cur.updatedAt = now
      updated++
    } else {
      out.push({
        id: crypto.randomUUID(),
        tag: str(raw.tag, 80),
        type: str(raw.type, 120),
        title: str(raw.title, 160),
        status: str(raw.status, 60),
        notes: str(raw.notes, 2000),
        attributes: attrsToObject(raw.attributes),
        issues: [],
        createdAt: now,
        updatedAt: now,
      })
      added++
    }
  }
  return { components: out, added, updated }
}

function removeComponents(existing, tags) {
  const drop = new Set(asArray(tags).map(norm).filter(Boolean))
  if (!drop.size) throw new ContentError('Give at least one component tag (or title) to remove.')
  const list = asArray(existing)
  const out = list.filter((c) => !drop.has(norm(c && c.tag)) && !drop.has(norm(c && c.title)))
  return { components: out, removed: list.length - out.length }
}

// ---------------------------------------------------------------------------
// Checklist sections
// ---------------------------------------------------------------------------

function makeQuestion(q, number) {
  const text = typeof q === 'string' ? q : (q && q.question_text)
  return {
    number,
    question_text: str(text, 1000).trim(),
    answer: null,
    cx_answer: null,
    cx_answered_by: null,
    cx_answered_at: null,
    status: null,
    answered_by: null,
    answered_at: null,
    is_complete: null,
    notes: (q && typeof q === 'object' && q.notes) ? str(q.notes, 1000) : null,
  }
}

function renumber(list) {
  return list.map((item, i) => ({ ...item, number: i + 1 }))
}

function cleanQuestionList(questions) {
  return asArray(questions)
    .map((q) => (typeof q === 'string' ? q : (q && q.question_text)))
    .filter((t) => str(t, 1000).trim())
}

function findSectionIndex(sections, ref) {
  if (ref == null || ref === '') throw new ContentError('section_number is required.')
  const want = norm(ref)
  let idx = sections.findIndex((s) => norm(s && s.number) === want)
  if (idx < 0) idx = sections.findIndex((s) => norm(s && s.title) === want)
  if (idx < 0) {
    const have = sections.map((s) => `${s.number}: ${s.title}`).join('; ') || 'none'
    throw new ContentError(`Checklist section "${ref}" not found. Existing sections: ${have}.`)
  }
  return idx
}

function addChecklistSection(existing, input) {
  const sections = asArray(existing).map((s) => clone(s))
  const title = str(input && input.title, 200).trim()
  if (!title) throw new ContentError('title is required.')
  if (sections.some((s) => norm(s && s.title) === norm(title))) {
    throw new ContentError(`A checklist section titled "${title}" already exists. Use update_checklist_section to change it.`)
  }
  const questions = cleanQuestionList(input.questions).map((q, i) => makeQuestion(q, i + 1))
  const section = {
    number: sections.length + 1,
    title,
    type: str(input.type, 120),
    system: str(input.system, 120),
    status: 'not started',
    is_complete: false,
    responsible: str(input.responsible, 120),
    notes: str(input.notes, 2000),
    questions,
    documents: [], photos: [], issues: [], settings: [], meta: [],
  }
  sections.push(section)
  return { checklists: renumber(sections), section: { number: sections.length, title, questions: questions.length } }
}

// Change a section's fields and/or its questions. Questions are matched by
// number. Recorded answers on questions that stay are preserved.
function updateChecklistSection(existing, input) {
  const sections = asArray(existing).map((s) => clone(s))
  const idx = findSectionIndex(sections, input.section_number)
  const sec = sections[idx]
  for (const f of ['title', 'type', 'responsible', 'notes', 'system']) {
    if (input[f] != null) sec[f] = str(input[f], f === 'notes' ? 2000 : 200)
  }
  let questions = asArray(sec.questions).map((q) => clone(q))
  if (Array.isArray(input.replace_questions)) {
    // Keep recorded answers when a question's text is unchanged.
    const byText = new Map(questions.map((q) => [norm(q.question_text), q]))
    questions = cleanQuestionList(input.replace_questions).map((t, i) => {
      const prev = byText.get(norm(t))
      return prev ? { ...prev, number: i + 1 } : makeQuestion(t, i + 1)
    })
  }
  if (Array.isArray(input.remove_question_numbers) && input.remove_question_numbers.length) {
    const drop = new Set(input.remove_question_numbers.map((n) => norm(n)))
    questions = questions.filter((q) => !drop.has(norm(q.number)))
  }
  if (Array.isArray(input.edit_questions)) {
    for (const e of input.edit_questions) {
      if (!e || e.number == null) continue
      const q = questions.find((x) => norm(x.number) === norm(e.number))
      if (!q) throw new ContentError(`Question ${e.number} not found in section "${sec.title}".`)
      if (e.question_text != null) q.question_text = str(e.question_text, 1000).trim()
      if (e.notes != null) q.notes = str(e.notes, 1000)
    }
  }
  if (Array.isArray(input.add_questions)) {
    for (const t of cleanQuestionList(input.add_questions)) questions.push(makeQuestion(t, 0))
  }
  sec.questions = renumber(questions)
  sections[idx] = sec
  return { checklists: sections, section: { number: sec.number, title: sec.title, questions: sec.questions.length } }
}

function removeChecklistSection(existing, ref) {
  const sections = asArray(existing).map((s) => clone(s))
  const idx = findSectionIndex(sections, ref)
  const [removed] = sections.splice(idx, 1)
  return { checklists: renumber(sections), removed: { title: removed.title } }
}

// ---------------------------------------------------------------------------
// Functional tests (normalizeTest is injected: it lives in agentTools.js and
// already knows the sequence/standard shapes the UI expects)
// ---------------------------------------------------------------------------

function findTestIndex(tests, ref) {
  if (ref == null || ref === '') throw new ContentError('test_number is required.')
  const want = norm(ref)
  let idx = tests.findIndex((t) => norm(t && t.number) === want)
  if (idx < 0) idx = tests.findIndex((t) => norm(t && t.name) === want)
  if (idx < 0) {
    const have = tests.map((t) => `${t.number}: ${t.name}`).join('; ') || 'none'
    throw new ContentError(`Functional test "${ref}" not found. Existing tests: ${have}.`)
  }
  return idx
}

// The agent passes steps as { step, expected }; the stored shape is rows.
function toTestInput(input) {
  return {
    number: input.number,
    name: input.name,
    description: input.description,
    notes: input.notes,
    kind: input.kind,
    rows: Array.isArray(input.steps) ? input.steps : undefined,
    columns: input.columns,
    tableRows: input.table_rows,
  }
}

function nextTestNumber(tests) {
  const prefixed = tests.filter((t) => /^FPT-\d+$/i.test(String(t && t.number || '')))
  if (prefixed.length || !tests.length) {
    const max = prefixed.reduce((m, t) => Math.max(m, parseInt(String(t.number).split('-')[1], 10) || 0), 0)
    return `FPT-${max + 1}`
  }
  return tests.length + 1
}

function addFunctionalTest(existing, input, normalizeTest) {
  const tests = asArray(existing).map((t) => clone(t))
  const name = str(input && input.name, 200).trim()
  if (!name) throw new ContentError('name is required.')
  if (tests.some((t) => norm(t && t.name) === norm(name))) {
    throw new ContentError(`A functional test named "${name}" already exists. Use update_functional_test to change it.`)
  }
  const raw = toTestInput(input)
  if (raw.number == null || raw.number === '') raw.number = nextTestNumber(tests)
  const test = normalizeTest(raw, tests.length)
  tests.push(test)
  return { functionalTests: tests, test: summarizeTest(test) }
}

function updateFunctionalTest(existing, input, normalizeTest) {
  const tests = asArray(existing).map((t) => clone(t))
  const idx = findTestIndex(tests, input.test_number)
  const cur = tests[idx]
  for (const f of ['name', 'description', 'notes']) {
    if (input[f] != null) cur[f] = str(input[f], f === 'name' ? 200 : 2000)
  }
  const kind = cur.kind === 'standard' ? 'standard' : 'sequence'
  if (kind === 'sequence') {
    if (Array.isArray(input.replace_steps)) {
      cur.rows = normalizeTest({ kind: 'sequence', rows: input.replace_steps }, idx).rows
    }
    if (Array.isArray(input.add_steps) && input.add_steps.length) {
      const extra = normalizeTest({ kind: 'sequence', rows: input.add_steps }, idx).rows
      const keep = asArray(cur.rows).filter((r) => r && (r.step || r.expected || r.actual))
      cur.rows = keep.concat(extra)
    }
  } else if (Array.isArray(input.replace_table_rows) || Array.isArray(input.add_table_rows)) {
    const columns = (cur.table && Array.isArray(cur.table.columns)) ? cur.table.columns : []
    const nameToKey = {}
    for (const c of columns) nameToKey[norm(c.name)] = c.key
    const mapRow = (r) => {
      const row = {}
      for (const c of columns) row[c.key] = ''
      for (const [k, v] of Object.entries(r || {})) {
        const key = nameToKey[norm(k)]
        if (key) row[key] = str(v, 500)
      }
      return row
    }
    const base = Array.isArray(input.replace_table_rows) ? [] : asArray(cur.table && cur.table.rows)
    const added = asArray(input.replace_table_rows || input.add_table_rows).map(mapRow)
    cur.table = { columns, rows: base.concat(added) }
  }
  tests[idx] = cur
  return { functionalTests: tests, test: summarizeTest(cur) }
}

function removeFunctionalTest(existing, ref) {
  const tests = asArray(existing).map((t) => clone(t))
  const idx = findTestIndex(tests, ref)
  const [removed] = tests.splice(idx, 1)
  return { functionalTests: tests, removed: { name: removed.name } }
}

// ---------------------------------------------------------------------------
// Compact views the model reads (never the whole record)
// ---------------------------------------------------------------------------

function summarizeTest(t) {
  const steps = t.kind === 'standard'
    ? asArray(t.table && t.table.rows).length
    : asArray(t.rows).filter((r) => r && (r.step || r.expected)).length
  return { number: t.number, name: t.name, kind: t.kind || 'sequence', [t.kind === 'standard' ? 'rows' : 'steps']: steps }
}

function contentOutline(record) {
  const checklists = asArray(record && record.checklists)
  const tests = asArray(record && record.functionalTests)
  const components = asArray(record && record.components)
  const attributes = asArray(record && record.attributes)
  return {
    attributes: attributes.map((a) => (a.value ? `${a.key}=${a.value}` : a.key)),
    components: components.map((c) => [c.tag, c.title || c.type].filter(Boolean).join(' — ')),
    checklistSections: checklists.map((s) => {
      const qs = asArray(s.questions || s.items)
      const answered = qs.filter((q) => q && (q.answer || q.cx_answer)).length
      return { number: s.number, title: s.title, questions: qs.length, ...(answered ? { answered } : {}) }
    }),
    functionalTests: tests.map(summarizeTest),
  }
}

function contentCounts(record) {
  const checklists = asArray(record && record.checklists)
  return {
    attributes: asArray(record && record.attributes).length,
    components: asArray(record && record.components).length,
    checklistSections: checklists.length,
    checklistQuestions: checklists.reduce((n, s) => n + asArray(s && (s.questions || s.items)).length, 0),
    functionalTests: asArray(record && record.functionalTests).length,
  }
}

function sectionDetail(record, ref) {
  const sections = asArray(record && record.checklists)
  const s = sections[findSectionIndex(sections, ref)]
  return {
    number: s.number,
    title: s.title,
    type: s.type || '',
    responsible: s.responsible || '',
    notes: s.notes || '',
    questions: asArray(s.questions || s.items).map((q) => ({
      number: q.number,
      text: q.question_text,
      ...(q.answer ? { answer: q.answer } : {}),
      ...(q.notes ? { notes: q.notes } : {}),
    })),
  }
}

function testDetail(record, ref) {
  const tests = asArray(record && record.functionalTests)
  const t = tests[findTestIndex(tests, ref)]
  const base = { number: t.number, name: t.name, kind: t.kind || 'sequence', description: t.description || '' }
  if (t.kind === 'standard') {
    const cols = asArray(t.table && t.table.columns)
    return {
      ...base,
      columns: cols.map((c) => c.name),
      rows: asArray(t.table && t.table.rows).map((r) => Object.fromEntries(cols.map((c) => [c.name, r[c.key] || '']))),
    }
  }
  return { ...base, steps: asArray(t.rows).map((r, i) => ({ n: i + 1, step: r.step, expected: r.expected, ...(r.actual ? { actual: r.actual } : {}) })) }
}

module.exports = {
  ContentError,
  setAttributes,
  upsertComponents,
  removeComponents,
  addChecklistSection,
  updateChecklistSection,
  removeChecklistSection,
  addFunctionalTest,
  updateFunctionalTest,
  removeFunctionalTest,
  contentOutline,
  contentCounts,
  sectionDetail,
  testDetail,
  attrsToObject,
}
