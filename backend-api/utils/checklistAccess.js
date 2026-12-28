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

module.exports = { checklistWriteProblem }
