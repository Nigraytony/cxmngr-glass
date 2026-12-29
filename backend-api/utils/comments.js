// Comments on issues and activities.
//
// Everyone on the project team who can open a record may comment on it, and edit
// or remove their own comments. Removing someone else's takes edit access.
//
// Clients send their whole list, but it can be an old or partly loaded copy, so
// a comment that is missing from it is kept. Removing one takes an explicit
// `{ _id, removed: true }`. The author always comes from the sign-in.
const { hasPermission } = require('../middleware/rbac')
const { isProjectMember } = require('./projectMembership')

const MAX_TEXT = 10000
const MAX_COMMENTS = 2000
const NOT_A_CHANGE = new Set(['projectId', '__v', '_id', 'id'])

const reject = (message, status = 400) => Object.assign(new Error(message), { status })
const timeOf = (value) => new Date(value || NaN).getTime()

function commentsOnly(body) {
  const keys = Object.keys(body || {}).filter((k) => !NOT_A_CHANGE.has(k))
  return keys.length === 1 && keys[0] === 'comments'
}

/** Everyone on the team who can open such records (`resource`: 'issues' or 'activities'). */
async function mayComment(user, project, resource) {
  return isProjectMember(project, user) && hasPermission(user, project, `${resource}.read`)
}

/**
 * May this person save `body` to an issue or activity (`resource`: 'issues' or
 * 'activities')? `project` needs `_id`, `team` and `users`.
 */
async function saveAccess(user, project, resource, body) {
  const canEdit = await hasPermission(user, project, `${resource}.update`)
  const canSave = canEdit ||
    (commentsOnly(body) && await mayComment(user, project, resource))
  return { canEdit, canSave }
}

/**
 * Apply the comments a client sent to the ones already stored. Returns the new
 * list, the comments to add, and whether anything else is different (`altered`:
 * a comment was edited or removed, or the client still had one that is gone).
 */
function planComments(existing, incoming, user, { canRemoveAny = false } = {}) {
  if (!Array.isArray(incoming)) throw reject('comments must be an array')
  const comments = (existing || []).map((c) => (typeof c.toObject === 'function' ? c.toObject() : { ...c }))
  const added = []
  let altered = false
  const me = String(user._id)

  for (const item of incoming) {
    if (!item || typeof item !== 'object') throw reject('Invalid comment')
    const id = item._id ? String(item._id) : ''
    // Older versions of the app send comments without their ids.
    const at = comments.findIndex((c) => (id
      ? String(c._id) === id
      : timeOf(c.createdAt) === timeOf(item.createdAt) && [me, String(item.userId || '')].includes(String(c.userId || ''))))
    const mine = at >= 0 && String(comments[at].userId) === me

    if (item.removed === true) {
      if (at < 0) continue
      if (!mine && !canRemoveAny) throw reject('You can only remove your own comments', 403)
      comments.splice(at, 1)
      altered = true
      continue
    }
    if (id && at < 0) { // removed by someone since this copy was loaded
      altered = true
      continue
    }

    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (at >= 0) {
      if (text === String(comments[at].text || '').trim()) continue
      if (!mine) throw reject('You can only edit your own comments', 403)
    }
    if (!text) throw reject('A comment needs some text')
    if (text.length > MAX_TEXT) throw reject(`A comment can be at most ${MAX_TEXT} characters`)
    if (at >= 0) {
      comments[at].text = text
      altered = true
      continue
    }
    if (comments.length >= MAX_COMMENTS) throw reject(`Too many comments (max ${MAX_COMMENTS})`)
    // Comments written offline keep the time they were written.
    const written = timeOf(item.createdAt)
    const comment = {
      userId: user._id,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email || 'Anonymous',
      avatar: user.avatar || (user.contact && user.contact.avatar) || '',
      text,
      createdAt: written <= Date.now() ? new Date(written) : new Date(),
    }
    comments.push(comment)
    added.push(comment)
  }
  return { comments, added, altered }
}

/**
 * Add comments without counting as a new version of the record. People comment
 * while others have it open; that must not make those people's saves fail.
 */
function addComments(Model, id, added) {
  return Model.findByIdAndUpdate(id, { $push: { comments: { $each: added } } }, { new: true, runValidators: true })
}

module.exports = { commentsOnly, mayComment, saveAccess, planComments, addComments }
