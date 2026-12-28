/**
 * Who may record checklist answers. A section can name the role responsible
 * for it; then only that role, a project admin or a CxA may change its answers,
 * and only an admin or CxA may change who is responsible.
 */
const { isGlobalAdmin, userMatchesTeamMember } = require('./projectMembership')

function answersEqual(a, b) {
  if (a === b) return true
  if (a === null || a === undefined) return (b === null || b === undefined)
  if (b === null || b === undefined) return false
  const ta = typeof a
  const tb = typeof b
  if ((ta !== 'object' && ta !== 'function') && (tb !== 'object' && tb !== 'function')) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function checklistKey(section) {
  if (!section || typeof section !== 'object') return ''
  const id = section._id || section.id
  if (id) return `id:${String(id)}`
  const num = section.number != null ? String(section.number) : ''
  const title = section.title != null ? String(section.title) : ''
  const discipline = section.discipline != null ? String(section.discipline) : ''
  const system = section.system != null ? String(section.system) : ''
  return `k:${num}|${title}|${discipline}|${system}`.toLowerCase()
}

function questionKey(q, idx) {
  if (!q || typeof q !== 'object') return `i:${idx}`
  if (q._id || q.id) return `id:${String(q._id || q.id)}`
  if (q.number != null) return `n:${String(q.number)}`
  if (q.question != null) return `q:${String(q.question)}`
  return `i:${idx}`
}

function findChangedChecklistAnswerSections(existingChecklists, incomingChecklists) {
  const existing = Array.isArray(existingChecklists) ? existingChecklists : []
  const incoming = Array.isArray(incomingChecklists) ? incomingChecklists : []

  const existingByKey = new Map()
  for (const sec of existing) {
    const k = checklistKey(sec)
    if (k) existingByKey.set(k, sec)
  }

  const changed = []
  for (const sec of incoming) {
    const k = checklistKey(sec)
    const prev = (k && existingByKey.has(k)) ? existingByKey.get(k) : null
    const prevQs = prev && Array.isArray(prev.questions) ? prev.questions : []
    const nextQs = sec && Array.isArray(sec.questions) ? sec.questions : []

    if (!nextQs.length) continue

    const prevByKey = new Map()
    for (let i = 0; i < prevQs.length; i++) {
      prevByKey.set(questionKey(prevQs[i], i), prevQs[i])
    }

    let count = 0
    for (let i = 0; i < nextQs.length; i++) {
      const nk = questionKey(nextQs[i], i)
      const oldQ = prevByKey.get(nk)
      const oldA = oldQ ? oldQ.answer : undefined
      const newA = nextQs[i] ? nextQs[i].answer : undefined
      if (!answersEqual(oldA, newA)) count++
    }

    if (count > 0) {
      const prevResp = prev && prev.responsible != null ? String(prev.responsible).trim() : ''
      const nextResp = sec && sec.responsible != null ? String(sec.responsible).trim() : ''
      changed.push({
        key: k,
        responsible: prevResp || nextResp,
        changedAnswers: count,
      })
    }
  }
  return changed
}

function sameRole(a, b) {
  const norm = (v) => (v == null ? '' : String(v)).trim().toLowerCase()
  return norm(a) === norm(b)
}

/** Why `user` may not save these checklists, or ''. `project` needs `team`. */
function checklistWriteProblem(user, project, existingChecklists, incomingChecklists) {
  if (isGlobalAdmin(user)) return ''
  const team = project && Array.isArray(project.team) ? project.team : []
  const member = team.find((t) => userMatchesTeamMember(t, user))
  if (!member) return 'Forbidden'
  if (sameRole(member.role, 'admin') || sameRole(member.role, 'cxa')) return ''

  // Checked even when no answer changes; otherwise someone could first make
  // themselves responsible and then answer.
  const existingByKey = new Map()
  for (const sec of Array.isArray(existingChecklists) ? existingChecklists : []) {
    const k = checklistKey(sec)
    if (k) existingByKey.set(k, sec)
  }
  for (const sec of Array.isArray(incomingChecklists) ? incomingChecklists : []) {
    const prev = existingByKey.get(checklistKey(sec))
    if (prev && !sameRole(prev.responsible, sec.responsible)) return 'Only project admins/CxA can change checklist responsible'
  }

  for (const { responsible } of findChangedChecklistAnswerSections(existingChecklists, incomingChecklists)) {
    if (responsible && !sameRole(responsible, member.role)) {
      return `Only users with the "${responsible}" role (or project admin/CxA) can update answers for this checklist.`
    }
  }
  return ''
}

const asArray = (v) => (Array.isArray(v) ? v : [])
const text = (v) => (v == null ? '' : String(v))
const ANSWERS = new Set(['', 'yes', 'no', 'na'])

function assignedRole(user, project) {
  const member = asArray(project && project.team).find((t) => userMatchesTeamMember(t, user))
  return text(member && member.role).trim()
}

/** Is `user`'s role the one responsible for any of these sections? */
function hasAssignedChecklist(user, project, checklists) {
  const role = assignedRole(user, project)
  return Boolean(role && asArray(checklists).some((sec) => sec && sameRole(sec.responsible, role)))
}

/**
 * For someone who can't edit checklists but is responsible for some of them:
 * the stored checklists with their answers, notes and completion filled in.
 * Everything else in `incoming` is left out, so an out-of-date copy of another
 * contractor's section can't undo that contractor's work.
 * Returns `{ checklists }` or `{ problem }`.
 */
function mergeAssignedAnswers(user, project, existing, incoming) {
  const role = assignedRole(user, project)
  const stored = asArray(existing)
  const sent = asArray(incoming)
  const outdated = { problem: 'You can only answer the checklists assigned to your role. If they were changed since you opened them, reload and try again.' }
  if (sent.length !== stored.length) return outdated

  const now = new Date().toISOString()
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || ''
  const checklists = []
  let changed = false
  // Only touch what differs: the page sends '' or null where a field was never set.
  const put = (target, field, value) => {
    if (text(target[field]) === text(value)) return
    target[field] = value
    changed = true
  }

  for (let i = 0; i < stored.length; i++) {
    const before = stored[i]
    const after = sent[i]
    if (!role || !before || !sameRole(before.responsible, role)) {
      checklists.push(before)
      continue
    }
    const questions = asArray(before.questions)
    const answers = asArray(after && after.questions)
    const sameSection = after && text(after.title) === text(before.title) && sameRole(after.responsible, before.responsible) &&
      answers.length === questions.length && questions.every((q, n) => q && answers[n] && text(answers[n].question_text) === text(q.question_text))
    if (!sameSection) return outdated

    const section = { ...before }
    put(section, 'notes', text(after.notes).slice(0, 5000))
    if (text(after.status) !== (text(before.status) || 'not started')) put(section, 'status', text(after.status).slice(0, 40))
    if (Boolean(after.is_complete) !== Boolean(before.is_complete)) put(section, 'is_complete', Boolean(after.is_complete))
    section.questions = questions.map((q, n) => {
      const question = { ...q }
      const answer = text(answers[n].answer)
      if (answer !== text(q.answer)) {
        if (!ANSWERS.has(answer)) return null
        put(question, 'answer', answer || null)
        question.is_complete = Boolean(answer)
        question.answered_by = answer ? name : null
        question.answered_at = answer ? now : null
      }
      put(question, 'notes', text(answers[n].notes).slice(0, 5000))
      return question
    })
    if (section.questions.includes(null)) return { problem: 'Answers must be yes, no or n/a.' }
    checklists.push(section)
  }

  // Nothing of theirs to save: say so if they tried to answer someone else's.
  if (!changed) {
    const problem = checklistWriteProblem(user, project, stored, sent)
    if (problem) return { problem }
  }
  return { checklists }
}

module.exports = { checklistWriteProblem, hasAssignedChecklist, mergeAssignedAnswers }
