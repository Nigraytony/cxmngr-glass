/**
 * Who may add photos to a piece of equipment or a system: whoever may edit it,
 * and whoever answers a checklist on it, to show the work. The latter may change
 * and remove only the photos they added.
 */
const { hasPermission } = require('../middleware/rbac')
const { hasAssignedChecklist } = require('./checklistAccess')

/**
 * 'all', 'own' or ''. `kind` is 'equipment' or 'systems'; `project` needs `_id`
 * and `team`; `record` needs `checklists`.
 */
async function photoAccess(user, project, kind, record) {
  if (await hasPermission(user, project, `${kind}.update`)) return 'all'
  if (hasAssignedChecklist(user, project, record && record.checklists)) return 'own'
  return (await hasPermission(user, project, `${kind}.checklists.update`)) ? 'own' : ''
}

/** Did `user` add this? `by` is the id stored with the photo. */
function addedBy(user, by) {
  const id = String((user && (user._id || user.id)) || '')
  return Boolean(id && by && String(by) === id)
}

module.exports = { photoAccess, addedBy }
