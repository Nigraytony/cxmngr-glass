// Readable names for the folders that hold a record's photos and attachments.
// Those folders are named by record id ("Attachments/Equipment/<id>") and the
// app finds them by that name, so the stored name stays and a label is added.
const mongoose = require('mongoose')

const join = (...parts) => parts.map((p) => String(p == null ? '' : p).trim()).filter(Boolean).join(' – ')

// Folder type (lowercase) -> how to look the record up and name it.
const TYPES = {
  equipment: { model: () => require('../models/equipment'), fields: 'tag title', name: (r) => join(r.tag, r.title) },
  activity: { model: () => require('../models/activity'), fields: 'name', name: (r) => join(r.name) },
  action: { model: () => require('../models/action'), fields: 'title', name: (r) => join(r.title) },
  issue: { model: () => require('../models/issue'), fields: 'number title', name: (r) => join(r.number != null ? `#${r.number}` : '', r.title) },
  task: { model: () => require('../models/task'), fields: 'wbs name', name: (r) => join(r.wbs, r.name) },
  system: { model: () => require('../models/system'), fields: 'tag name', name: (r) => join(r.tag, r.name) },
  template: { model: () => require('../models/template'), fields: 'tag title', name: (r) => join(r.tag, r.title) },
  space: { model: () => require('../models/space'), fields: 'tag title', name: (r) => join(r.tag, r.title), projectField: 'project' },
}

const RECORD_PATH = /^(Attachments|Photos)\/([^/]+)\/([0-9a-f]{24})(?=\/|$)/i

/**
 * Map each folder's id to { label, labelPath, isRecord }.
 * `folders` need _id, name and path. Records are only read from this project.
 */
async function docFolderLabels(projectId, folders) {
  const wanted = new Map() // type -> Set of record ids
  for (const f of folders) {
    const m = RECORD_PATH.exec(String(f.path || ''))
    const type = m && m[2].toLowerCase()
    if (!type || !TYPES[type]) continue
    if (!wanted.has(type)) wanted.set(type, new Set())
    wanted.get(type).add(m[3].toLowerCase())
  }

  const names = new Map() // "type:id" -> name
  await Promise.all([...wanted].map(async ([type, ids]) => {
    const t = TYPES[type]
    const rows = await t.model()
      .find({ _id: { $in: [...ids].map((id) => new mongoose.Types.ObjectId(id)) }, [t.projectField || 'projectId']: projectId })
      .select(t.fields)
      .lean()
    for (const r of rows) names.set(`${type}:${String(r._id)}`, t.name(r))
  }))

  const out = new Map()
  for (const f of folders) {
    const path = String(f.path || f.name || '')
    const m = RECORD_PATH.exec(path)
    if (!m) {
      out.set(String(f._id), { label: String(f.name || ''), labelPath: path, isRecord: false })
      continue
    }
    const recordName = names.get(`${m[2].toLowerCase()}:${m[3].toLowerCase()}`) || `Unknown ${m[2].toLowerCase()} (${m[3].slice(-6)})`
    const rest = path.slice(m[0].length)
    out.set(String(f._id), {
      label: rest ? String(f.name || '') : recordName,
      labelPath: `${m[1]}/${m[2]}/${recordName}${rest}`,
      isRecord: !rest,
    })
  }
  return out
}

module.exports = { docFolderLabels }
