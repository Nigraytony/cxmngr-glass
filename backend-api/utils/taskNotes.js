/**
 * Tasks have one text field, `notes`. They used to have a `description` too,
 * which only the Agent and imports filled in; its text belongs in the notes.
 */
const Task = require('../models/task')

const text = (v) => (typeof v === 'string' ? v.trim() : '')

/** The description's text, then the notes; once only when they repeat each other. */
function joinNotes(description, notes) {
  const a = text(description)
  const b = text(notes)
  if (!a || b.includes(a)) return b
  return a.includes(b) ? a : `${a}\n\n${b}`
}

/** Older apps and files still send a description. Returns the fields with it moved into the notes. */
function withoutDescription(fields, savedNotes = '') {
  const { description, ...rest } = fields
  if (text(description)) rest.notes = joinNotes(description, rest.notes === undefined ? savedNotes : rest.notes)
  return rest
}

/**
 * Move the text of tasks saved with a description, once. Runs at startup; tasks
 * already done are not touched. A task changed meanwhile is left for next time.
 */
async function moveDescriptionsToNotes() {
  const tasks = Task.collection // `description` is no longer in the model
  let moved = 0
  let batch = []
  const flush = async () => {
    if (!batch.length) return
    const result = await tasks.bulkWrite(batch, { ordered: false })
    moved += result.modifiedCount || 0
    batch = []
  }
  for await (const t of tasks.find({ description: { $gt: '' } }, { projection: { description: 1, notes: 1 } })) {
    const same = { _id: t._id, description: t.description, notes: t.notes === undefined ? { $exists: false } : t.notes }
    batch.push({ updateOne: { filter: same, update: { $set: { notes: joinNotes(t.description, t.notes) }, $unset: { description: '' } } } })
    if (batch.length >= 200) await flush()
  }
  await flush()
  return moved
}

module.exports = { joinNotes, withoutDescription, moveDescriptionsToNotes }
