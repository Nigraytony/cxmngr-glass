// Checklists and functional tests have permissions of their own, apart from the
// equipment or system they are on. Whatever sends such a record goes through here.
const { hasPermission } = require('../middleware/rbac')
const { hasAssignedChecklist } = require('./checklistAccess')

const PARTS = { checklists: ['checklists'], functionalTests: ['functionalTests', 'fptSignatures'] }
const ACTIONS = ['read', 'update', 'create', 'delete']

/** May this person see this part? Whoever may change it may see it too. */
async function maySeePart(can, kind, part) {
  // Roles have one switch for both kinds, named after equipment.
  for (const scope of new Set([kind, 'equipment'])) {
    for (const action of ACTIONS) {
      if (await can(`${scope}.${part}.${action}`)) return true // eslint-disable-line no-await-in-loop
    }
  }
  return false
}

/**
 * Returns a function giving a copy of a plain record without the parts this
 * person may not see. They are left out, not emptied: a page that saves the
 * record again must not clear them. `hiddenContent` names them for the page.
 * Someone responsible for one of the checklists sees them. `project` needs `team`.
 */
async function contentFilter(user, project, kind, can = (p) => hasPermission(user, project, p)) {
  const [checklists, functionalTests] = await Promise.all(Object.keys(PARTS).map((part) => maySeePart(can, kind, part)))
  if (checklists && functionalTests) return (record) => record
  return (record) => {
    if (!record) return record
    const hidden = []
    if (!checklists && !hasAssignedChecklist(user, project, record.checklists)) hidden.push('checklists')
    if (!functionalTests) hidden.push('functionalTests')
    const out = { ...record, hiddenContent: hidden }
    for (const part of hidden) for (const field of PARTS[part]) delete out[field]
    return out
  }
}

module.exports = { contentFilter }
