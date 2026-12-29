// Who sees a draft activity: its author and the people who run the project.

const mongoose = require('mongoose')
const { userMatchesTeamMember } = require('./projectMembership')

function lower(v) {
  return String(v || '').trim().toLowerCase()
}

/** Needs the project's `team`. */
function seesAllDrafts(user, project) {
  if (['admin', 'globaladmin', 'superadmin'].includes(lower(user && user.role))) return true
  const member = ((project && project.team) || []).find((t) => userMatchesTeamMember(t, user))
  return Boolean(member) && ['admin', 'cxa'].includes(lower(member.role))
}

/** Query conditions for the activities this person may see. Also fit for $match. */
function visibleActivities(user, project) {
  if (seesAllDrafts(user, project)) return {}
  const published = { status: { $exists: true, $nin: ['draft', '', null] } }
  const id = String((user && (user._id || user.id)) || '')
  if (!mongoose.Types.ObjectId.isValid(id)) return published
  return { $or: [published, { createdBy: new mongoose.Types.ObjectId(id) }] }
}

module.exports = { seesAllDrafts, visibleActivities }
