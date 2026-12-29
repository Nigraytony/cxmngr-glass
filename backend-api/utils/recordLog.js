// The history of a project's records: who created, changed or deleted what.
//
// The server writes it whenever a record is saved, whoever saves it (any role,
// the Agent, an import). Each entry goes on the record, for its Logs tab, and a
// short one on the project, for Project Logs. A failure here never fails the save.
const mongoose = require('mongoose')
const { hasPermission } = require('../middleware/rbac')
const { seesAllDrafts, visibleActivities } = require('./activityDrafts')

const MAX_LOGS = 5000

const KINDS = {
  spaces: { type: 'space', label: 'Space', name: (d) => d.title || d.tag },
  activities: { type: 'activity', label: 'Activity', name: (d) => d.name },
  issues: { type: 'issue', label: 'Issue', name: (d) => [d.number && `#${d.number}`, d.title].filter(Boolean).join(' ') },
  equipment: { type: 'equipment', label: 'Equipment', name: (d) => d.tag || d.title },
  systems: { type: 'system', label: 'System', name: (d) => d.name || d.tag },
  tasks: { type: 'task', label: 'Task', name: (d) => d.name },
  templates: { type: 'template', label: 'Template', name: (d) => d.tag || d.title },
}
// Model files, loaded on use to avoid import cycles.
const MODEL_FILES = {
  spaces: 'space', activities: 'activity', issues: 'issue', equipment: 'equipment', systems: 'system', tasks: 'task', templates: 'template',
}
// eslint-disable-next-line global-require, import/no-dynamic-require
const modelOf = (kind) => require(`../models/${MODEL_FILES[kind]}`)

// Bookkeeping, or files that are logged when they are added or removed.
const NOT_CHANGES = new Set(['_id', 'id', '__v', 'createdAt', 'updatedAt', 'createdBy', 'projectId', 'project', 'logs', 'photos', 'attachments'])
// Project Logs already has an entry from the checklist and test panels for each
// answer, comments show on the record, and a drag in the task list renumbers many tasks.
const NOT_FOR_PROJECT = new Set(['checklists', 'functionalTests', 'fptSignatures', 'comments', 'wbs', 'parentId'])
const FIELD_NAMES = {
  descriptionHtml: 'description', assignedTo: 'assignee', severity: 'priority', wbs: 'WBS', oprItemIds: 'OPR items',
  fptSignatures: 'test signatures', issueIds: 'issues', metaData: 'metadata',
}

function fieldName(field) {
  return FIELD_NAMES[field] || field.replace(/Ids$/, '').replace(/Id$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()
}

const isEmpty = (v) => v === undefined || v === null || v === '' ||
  (typeof v === 'object' && !(v instanceof Date) && Object.keys(v).length === 0)

function comparable(value) {
  if (isEmpty(value)) return ''
  // Saving a list again gives its items new ids; that isn't a change.
  return JSON.stringify(value, (k, v) => (k === '_id' && v ? undefined : v))
}

function summary(value) {
  if (isEmpty(value) || value instanceof mongoose.Types.ObjectId) return ''
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? '' : 's'}`
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10)
  if (typeof value === 'object') return ''
  const text = String(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  if (/^[a-f0-9]{24}$/i.test(text)) return ''
  return text.length > 60 ? `${text.slice(0, 57)}…` : text
}

const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc || {})

/** What is different between two copies of a record: [{ field, from, to }]. */
function changesBetween(before, after) {
  const a = plain(before)
  const b = plain(after)
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => !NOT_CHANGES.has(k) && comparable(a[k]) !== comparable(b[k]))
    .map((field) => ({ field, from: summary(a[field]), to: summary(b[field]) }))
}

function personName(user) {
  if (!user) return null
  return [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email || null
}

function entry(user, agent, fields) {
  const by = personName(user)
  return { ts: new Date(), ...(by ? { by } : {}), ...(agent ? { source: 'agent' } : {}), ...fields }
}

const push = (event) => ({ $push: { logs: { $each: [event], $slice: -MAX_LOGS } } })
// Being logged doesn't count as a change to the record.
const QUIET = { timestamps: false }

async function save(kind, ids, projectId, recordEvent, projectEvent) {
  try {
    await Promise.all([
      recordEvent && ids.length && modelOf(kind).updateMany({ _id: { $in: ids } }, push(recordEvent), QUIET),
      // eslint-disable-next-line global-require
      projectEvent && projectId && require('../models/project').updateOne({ _id: projectId }, push(projectEvent), QUIET),
    ])
  } catch (err) {
    console.error('[recordLog] could not log', kind, err && err.message)
  }
}

const projectOf = (doc) => doc.projectId || doc.project
const byAgent = (agent) => (agent ? ' (by the Agent)' : '')

// Only its author and the project's admins may know about a draft activity, but
// every member can read Project Logs.
function projectName(kind, doc) {
  if (kind === 'activities' && String(doc.status || 'draft').toLowerCase() === 'draft') return ''
  return KINDS[kind].name(doc) || ''
}

const sentence = (label, verb, name, agent) => `${label} ${verb}${name ? `: ${name}` : ''}${byAgent(agent)}`

function projectEntry(kind, doc, user, agent, action, verb, details = {}) {
  const { type, label } = KINDS[kind]
  const name = projectName(kind, doc)
  const what = kind === 'activities' && !name ? 'Draft activity' : label
  return entry(user, agent, {
    type: `${type}.${action}`,
    entity: kind,
    message: sentence(what, verb, name, agent),
    details: { id: String(doc._id), ...(name ? { name } : {}), ...details },
  })
}

async function logCreated(kind, doc, user, { agent = false } = {}) {
  const name = KINDS[kind].name(doc) || ''
  await save(kind, [doc._id], projectOf(doc),
    entry(user, agent, { type: 'create', message: sentence(KINDS[kind].label, 'created', name, agent) }),
    projectEntry(kind, doc, user, agent, 'create', 'created'))
}

async function logUpdated(kind, before, after, user, { agent = false } = {}) {
  const changes = changesBetween(before, after)
  if (!changes.length) return
  const { label, name } = KINDS[kind]
  const list = (all) => [...new Set(all.map((c) => fieldName(c.field)))].join(', ')
  const forProject = agent ? changes : changes.filter((c) => !NOT_FOR_PROJECT.has(c.field))
  const doc = plain(after)
  await save(kind, [doc._id], projectOf(doc),
    entry(user, agent, { type: 'update', message: `${sentence(label, 'updated', name(doc), agent)} — ${list(changes)}`, details: { changes } }),
    forProject.length
      ? projectEntry(kind, doc, user, agent, 'update', 'updated', { changed: list(forProject) })
      : null)
}

/** `kept`: the record is only marked as deleted, so it has a log of its own. */
async function logDeleted(kind, doc, user, { agent = false, kept = false } = {}) {
  const name = KINDS[kind].name(doc) || ''
  await save(kind, [doc._id], projectOf(doc),
    kept ? entry(user, agent, { type: 'delete', message: sentence(KINDS[kind].label, 'deleted', name, agent) }) : null,
    projectEntry(kind, doc, user, agent, 'delete', 'deleted'))
}

/**
 * One action on many records at once: `message` goes on each of them and
 * `projectMessage` once on the project.
 */
async function logMany(kind, ids, projectId, user, { action, message, projectMessage, agent = false }) {
  if (!ids.length) return
  await save(kind, ids, projectId,
    message ? entry(user, agent, { type: action, message: message + byAgent(agent) }) : null,
    entry(user, agent, {
      type: `${KINDS[kind].type}.${action}`,
      entity: kind,
      message: projectMessage + byAgent(agent),
      details: { count: ids.length },
    }))
}

// Entries that apps from before the server wrote them still send.
const WRITTEN_BY_SERVER = new Set([
  'create', 'update', 'delete', 'equipment.save', 'equipment.delete', 'checklist.save', 'fpt.save', 'component.update',
])
const PROJECT_WRITTEN_BY_SERVER = new RegExp(`^(${Object.values(KINDS).map((k) => k.type).join('|')})\\.(create|update|delete|import|duplicate|components\\.update)$`)

const isServerEntry = (event) => WRITTEN_BY_SERVER.has(event.type)
const isServerProjectEntry = (event) => PROJECT_WRITTEN_BY_SERVER.test(event.type)

const kindNamed = (name) => {
  const n = String(name || '').toLowerCase()
  return Object.keys(KINDS).find((k) => k === n || KINDS[k].type === n) || null
}

/** The kind of record an entry is about, or null. */
function kindOfEntry(event) {
  if (!event) return null
  const type = String(event.type || '')
  return kindNamed(event.entity) || (type.includes('.') ? kindNamed(type.split('.')[0]) : null)
}

// ---- Who may read an entry. Logs never tell more than the pages would. ----

// Entries about the project itself.
const PROJECT_EVENTS = new Set(['create', 'update', 'delete', 'archive', 'restore'])

/** Remembers the answers, as a log asks the same few questions many times. */
function permissionsOf(user, project) {
  const known = new Map()
  return (permission) => {
    if (!known.has(permission)) known.set(permission, hasPermission(user, project, permission))
    return known.get(permission)
  }
}

function permissionsFor(event, kind) {
  const needed = [`${kind}.read`]
  if (event.module === 'checklists') needed.push('equipment.checklists.read')
  if (event.module === 'fpt') needed.push('equipment.functionalTests.read')
  if (/issue/i.test(String(event.type))) needed.push('issues.read')
  return needed
}

async function mayAll(may, permissions) {
  return (await Promise.all(permissions.map(may))).every(Boolean)
}

/** Which of these activities still exist, and which this person may open. */
async function activityAccess(entries, user, project) {
  const ids = [...new Set(entries.map((e) => String((e.details && e.details.id) || '')))].filter((id) => mongoose.Types.ObjectId.isValid(id))
  const Activity = modelOf('activities')
  const inProject = { _id: { $in: ids }, projectId: project._id }
  const [existing, open] = await Promise.all([
    Activity.find(inProject).select('_id').lean(),
    Activity.find({ $and: [inProject, visibleActivities(user, project)] }).select('_id').lean(),
  ])
  const set = (list) => new Set(list.map((d) => String(d._id)))
  return { existing: set(existing), open: set(open) }
}

/** The entries of Project Logs this person may read. `project` needs `team`. */
async function visibleProjectLogs(logs, user, project) {
  const may = permissionsOf(user, project)
  const manages = await may('projects.update')
  const allDrafts = seesAllDrafts(user, project)
  const activities = allDrafts ? null : await activityAccess(logs.filter((e) => kindOfEntry(e) === 'activities'), user, project)

  const shown = await Promise.all(logs.map(async (e) => {
    const kind = kindOfEntry(e)
    const { ts, by, source, type, entity, message } = e
    if (!kind) {
      if (manages) return e
      // Details can hold the whole project; anything unknown stays with its managers.
      return PROJECT_EVENTS.has(type) ? { ts, by, type, message } : null
    }
    if (!await mayAll(may, permissionsFor(e, kind))) return null
    if (kind !== 'activities' || allDrafts) return e
    const id = String((e.details && e.details.id) || '')
    // Of a deleted activity, only entries with `entity` are known to leave out drafts' names.
    if (activities.open.has(id) || (!activities.existing.has(id) && entity)) return e
    if (entity && !(e.details && e.details.name)) return e
    return { ts, by, source, type, entity: kind, message: `Activity ${String(type).split('.')[1] || 'change'}d` }
  }))
  return shown.filter(Boolean)
}

/** A record's entries, without those about other kinds this person may not read. */
async function visibleRecordLogs(kind, logs, user, project) {
  const may = permissionsOf(user, project)
  const shown = await Promise.all(logs.map(async (e) => {
    const about = kindOfEntry(e)
    return !about || about === kind || mayAll(may, [`${about}.read`])
  }))
  return logs.filter((e, i) => shown[i])
}

/** Stored entries, newest first. */
function newestFirst(logs, { type } = {}) {
  const time = (e) => (e && e.ts ? new Date(e.ts).getTime() : 0)
  return (Array.isArray(logs) ? logs : [])
    .filter((e) => e && (!type || e.type === type))
    .sort((a, b) => time(b) - time(a))
}

/**
 * GET /:id/logs?limit=200&type=update. The route checks the `<kind>.read`
 * permission first; `canView(req, doc)` can refuse a single record.
 */
function readLogs(kind, { canView } = {}) {
  return async (req, res) => {
    try {
      const doc = await modelOf(kind).findById(req.params.id).select('logs projectId project status createdBy').lean()
      if (!doc || (canView && !await canView(req, doc))) return res.status(404).send({ error: `${KINDS[kind].label} not found` })
      // eslint-disable-next-line global-require
      const project = await require('../models/project').findById(projectOf(doc)).select('team').lean()
      const logs = await visibleRecordLogs(kind, newestFirst(doc.logs, { type: req.query.type ? String(req.query.type) : null }), req.user, project)
      return res.status(200).send(logs.slice(0, Math.max(1, Math.min(1000, Number(req.query.limit) || 200))))
    } catch (err) {
      console.error(`get ${kind} logs error`, err)
      return res.status(500).send({ error: 'Failed to load logs' })
    }
  }
}

module.exports = {
  changesBetween, personName, logCreated, logUpdated, logDeleted, logMany, isServerEntry, isServerProjectEntry, newestFirst, readLogs, visibleProjectLogs,
}
