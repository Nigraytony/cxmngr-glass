/**
 * Who may add photos to a record: whoever may edit it, and to show the work also
 * - on equipment and systems, whoever answers a checklist on it;
 * - on issues and activities, everyone who may comment on it (utils/comments.js).
 * The latter may change and remove only the photos they added.
 */
const { hasPermission } = require('../middleware/rbac')
const { hasAssignedChecklist } = require('./checklistAccess')
const { mayComment } = require('./comments')

/**
 * 'all', 'own' or ''. `kind` is 'equipment' or 'systems'; `project` needs `_id`
 * and `team`; `record` needs `checklists`.
 */
async function photoAccess(user, project, kind, record) {
  if (await hasPermission(user, project, `${kind}.update`)) return 'all'
  if (hasAssignedChecklist(user, project, record && record.checklists)) return 'own'
  return (await hasPermission(user, project, `${kind}.checklists.update`)) ? 'own' : ''
}

/**
 * The same for `kind` 'issues' or 'activities'. `project` needs `_id`, `team` and
 * `users`; `record` needs `status`, and `createdBy` for an activity.
 */
async function sharedPhotoAccess(user, project, kind, record) {
  if (await hasPermission(user, project, `${kind}.update`)) return 'all'
  const status = String(record.status || '').trim().toLowerCase()
  if (kind === 'issues' && ['closed', 'canceled', 'cancelled'].includes(status)) return ''
  // Others can't open a draft.
  if (kind === 'activities' && (!status || status === 'draft') && !addedBy(user, record.createdBy)) return ''
  return (await mayComment(user, project, kind)) ? 'own' : ''
}

/** Did `user` add this? `by` is the id stored with the photo. */
function addedBy(user, by) {
  const id = String((user && (user._id || user.id)) || '')
  return Boolean(id && by && String(by) === id)
}

module.exports = { photoAccess, sharedPhotoAccess, addedBy }
