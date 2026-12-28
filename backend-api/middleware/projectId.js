/**
 * Which project a request is about.
 *
 * Routes carry the project id in the path, the body or the query string. A
 * guard and the handler behind it may not read the same one, so a request that
 * names two different projects is refused: otherwise a caller could pass the
 * guard with their own project and be served someone else's.
 */
const mongoose = require('mongoose')

class ProjectIdError extends Error {}

const SOURCES = [
  ['body', 'project'],
  ['params', 'project'],
  ['body', 'projectId'],
  ['query', 'projectId'],
  ['query', 'project'],
  ['params', 'projectId'],
]

function asId(value) {
  // A populated project document counts as its id.
  const v = value && typeof value === 'object' && !Array.isArray(value) && value._id ? value._id : value
  return v === undefined || v === null || v === '' ? '' : String(v)
}

/** The one project id the request names, or ''. Throws ProjectIdError when they differ. */
function requestProjectId(req) {
  let found = ''
  for (const [part, name] of SOURCES) {
    const id = asId(req[part] && req[part][name])
    if (!id) continue
    if (!mongoose.Types.ObjectId.isValid(id)) throw new ProjectIdError(`Invalid ${name}`)
    if (found && found.toLowerCase() !== id.toLowerCase()) throw new ProjectIdError('The request names two different projects')
    found = id
  }
  return found
}

module.exports = { ProjectIdError, requestProjectId }
