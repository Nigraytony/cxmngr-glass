const mongoose = require('mongoose')
const Issue = require('../models/issue')

const MAX_LINKED_ISSUES = 2000

function normalizeIssueIds(input) {
  if (input === null || typeof input === 'undefined') return []
  if (!Array.isArray(input)) throw new Error('issues must be an array')
  const ids = new Set()
  for (const raw of input) {
    const id = String((raw && (raw.id || raw._id)) || raw || '').trim()
    if (!id) continue
    if (!mongoose.Types.ObjectId.isValid(id)) throw new Error(`Invalid issue id: ${id}`)
    ids.add(id)
  }
  return [...ids]
}

/**
 * The issue ids to store on a record. Newly added ids must belong to the
 * project. Ids that were already linked but no longer do (deleted issues,
 * legacy data) are dropped instead of rejecting the save.
 */
async function resolveLinkedIssues(input, previous, projectId) {
  const ids = normalizeIssueIds(input)
  if (ids.length > MAX_LINKED_ISSUES) throw new Error(`Too many issues (max ${MAX_LINKED_ISSUES})`)
  if (!ids.length) return []
  const linked = new Set((previous || []).map((v) => String((v && (v._id || v.id)) || v)))
  const found = await Issue.find({ _id: { $in: ids }, projectId }, { _id: 1 }).lean()
  const valid = new Set(found.map((d) => String(d._id)))
  if (ids.some((id) => !valid.has(id) && !linked.has(id))) {
    throw new Error('One or more issues are invalid for this project')
  }
  return ids.filter((id) => valid.has(id))
}

module.exports = { resolveLinkedIssues }
