// Apply the comments a client sent to the ones already stored.
//
// Clients send their whole list, but it can be an old or partly loaded copy, so
// a comment that is missing from it is kept. Removing one takes an explicit
// `{ _id, removed: true }`. The author always comes from the sign-in.
const MAX_TEXT = 10000
const MAX_COMMENTS = 2000

const reject = (message, status = 400) => Object.assign(new Error(message), { status })
const timeOf = (value) => new Date(value || NaN).getTime()

function mergeComments(existing, incoming, user) {
  if (!Array.isArray(incoming)) throw reject('comments must be an array')
  const out = (existing || []).map((c) => (typeof c.toObject === 'function' ? c.toObject() : { ...c }))
  const me = String(user._id)

  for (const item of incoming) {
    if (!item || typeof item !== 'object') throw reject('Invalid comment')
    const id = item._id ? String(item._id) : ''
    // A comment added earlier on the same page may come back without its id.
    const at = out.findIndex((c) => (id
      ? String(c._id) === id
      : String(c.userId) === me && timeOf(c.createdAt) === timeOf(item.createdAt)))

    if (item.removed === true) {
      if (at >= 0) out.splice(at, 1)
      continue
    }
    if (id && at < 0) continue // removed by someone since this copy was loaded

    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (at >= 0) {
      if (text === String(out[at].text || '').trim()) continue
      if (String(out[at].userId) !== me) throw reject('You can only edit your own comments', 403)
    }
    if (!text) throw reject('A comment needs some text')
    if (text.length > MAX_TEXT) throw reject(`A comment can be at most ${MAX_TEXT} characters`)
    if (at >= 0) {
      out[at].text = text
      continue
    }
    if (out.length >= MAX_COMMENTS) throw reject(`Too many comments (max ${MAX_COMMENTS})`)
    // Comments written offline keep the time they were written.
    const written = timeOf(item.createdAt)
    out.push({
      userId: user._id,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email || 'Anonymous',
      avatar: user.avatar || (user.contact && user.contact.avatar) || '',
      text,
      createdAt: written <= Date.now() ? new Date(written) : new Date(),
    })
  }
  return out
}

module.exports = { mergeComments }
