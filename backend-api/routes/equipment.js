const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Equipment = require('../models/equipment');
const Issue = require('../models/issue')
const Project = require('../models/project');
const DocFolder = require('../models/docFolder')
const DocFile = require('../models/docFile')
const OprItem = require('../models/oprItem')
const Space = require('../models/space');
const { auth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { requireActiveProject } = require('../middleware/subscription');
const { requireFeature, enforceLimit } = require('../middleware/planGuard');
const { rateLimit } = require('../middleware/rateLimit');
const { requireNotDisabled } = require('../middleware/killSwitch');
const { isObjectId, requireBodyField, requireObjectIdBody, requireObjectIdParam, requireIntParam } = require('../middleware/validate');
const { tryDeleteLocalUpload } = require('../utils/uploads')
const { cascadeEquipment } = require('../utils/cascadeDelete');
const { readExpectedVersion, applyOptimisticUpdate, sendConflict } = require('../utils/optimisticLock');
const { resolveLinkedIssues } = require('../utils/linkedIssues');
const { applyClientId } = require('../utils/clientId');
const runMiddleware = require('../middleware/runMiddleware');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const sanitizeHtml = require('sanitize-html');
const XLSX = require('xlsx')
const { buildSafeRegex } = require('../utils/search')
const { normalizeLogEvent } = require('../utils/logEvent')

// Defensive: validate `:id` params everywhere in this router to avoid CastErrors and 500s.
router.param('id', (req, res, next, value) => {
  if (!isObjectId(value)) return res.status(400).send({ error: 'Invalid id' })
  return next()
})

function normalizeSortBy(value, allowed, fallback) {
  const s = String(value || '').trim()
  return allowed.has(s) ? s : fallback
}

function normalizeSortDir(value) {
  return String(value || '').toLowerCase() === 'asc' ? 1 : -1
}

function normalizeShortString(value, { maxLen = 64 } = {}) {
  if (value === undefined || value === null) return null
  const s = String(value).trim()
  if (!s) return null
  if (s.length > maxLen) return null
  return s
}

function normalizeOptionalFilterString(value, { maxLen = 64, allowAll = true } = {}) {
  if (value === undefined || value === null) return null
  const s = String(value).trim()
  if (!s) return null
  if (allowAll && s.toLowerCase() === 'all') return null
  if (s.length > maxLen) return undefined
  return s
}

function normalizeIsoDateOnly(value) {
  if (value === undefined || value === null) return null
  const s = String(value).trim()
  if (!s) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined
  return s
}

function normalizeObjectIdList(value, { max = 50 } = {}) {
  if (value === undefined) return undefined
  const list = Array.isArray(value) ? value : [value]
  const out = []
  const seen = new Set()
  for (const v of list) {
    const s = String(v || '').trim()
    if (!s) continue
    if (!mongoose.Types.ObjectId.isValid(s)) return null
    const key = s.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
    if (out.length > max) return null
  }
  return out
}

async function validateOprItemIds({ projectId, oprItemIds }) {
  const ids = normalizeObjectIdList(oprItemIds, { max: 100 })
  if (ids === undefined) return { ids: undefined }
  if (ids === null) return { error: 'Invalid oprItemIds' }
  if (ids.length === 0) return { ids: [] }
  const orgId = String(projectId)
  const rows = await OprItem.find({ _id: { $in: ids }, orgId, projectId, status: 'active' }).select('_id').lean()
  const ok = new Set(rows.map((r) => String(r._id)))
  if (ok.size !== ids.length) return { error: 'Invalid oprItemIds (must belong to this project)' }
  return { ids }
}

const LIST_SORT_FIELDS = new Set([
  'updatedAt',
  'createdAt',
  'number',
  'tag',
  'title',
  'type',
  'system',
  'status',
])

function isProdEnv() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production'
}

function safeErrorMessage(err, fallback) {
  const fb = fallback || 'Server error'
  if (isProdEnv()) return fb
  const msg = err && (err.message || err.error || (typeof err === 'string' ? err : null))
  return msg ? String(msg) : fb
}

function sendServerError(res, err, fallback) {
  return res.status(500).send({ error: safeErrorMessage(err, fallback) })
}

function isoDateOnlyStartUtc(iso) {
  return new Date(`${iso}T00:00:00.000Z`)
}

function isoDateOnlyNextDayStartUtc(iso) {
  const d = isoDateOnlyStartUtc(iso)
  d.setUTCDate(d.getUTCDate() + 1)
  return d
}

function mergeAnd(filter, clauses) {
  if (!Array.isArray(clauses) || clauses.length === 0) return
  if (Array.isArray(filter.$and)) filter.$and.push(...clauses)
  else filter.$and = clauses
}

function buildExactRegex(raw, { maxLen = 128 } = {}) {
  const base = buildSafeRegex(raw, { maxLen, flags: 'i' })
  if (!base) return null
  return new RegExp(`^${base.source}$`, 'i')
}

function parseTagsFilter(raw) {
  const s = String(raw || '').trim()
  if (!s) return []
  if (s.length > 512) return null
  const parts = s.split(',').map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30)
  const rxs = []
  for (const t of parts) {
    const rx = buildExactRegex(t, { maxLen: 64 })
    if (rx) rxs.push(rx)
  }
  return rxs
}

async function applyEquipmentListFilters({ filter, query, projectObjectId }) {
  const and = []

  if (query.search) {
    const rx = buildSafeRegex(query.search, { maxLen: 128 })
    if (rx) filter.$or = [
      { tag: { $regex: rx } },
      { title: { $regex: rx } },
      { type: { $regex: rx } },
      { system: { $regex: rx } },
    ]
  }

  if (query.type !== undefined) {
    const v = normalizeOptionalFilterString(query.type)
    if (v === undefined) return 'Invalid type'
    if (v) filter.type = v
  }
  if (query.system !== undefined) {
    const v = normalizeOptionalFilterString(query.system)
    if (v === undefined) return 'Invalid system'
    if (v) {
      const rx = buildExactRegex(v, { maxLen: 128 })
      if (rx) and.push({ system: { $regex: rx } })
    }
  }
  if (query.status !== undefined) {
    const v = normalizeOptionalFilterString(query.status)
    if (v === undefined) return 'Invalid status'
    if (v) filter.status = v
  }

  if (query.location !== undefined) {
    const v = normalizeOptionalFilterString(query.location, { maxLen: 128, allowAll: false })
    if (v === undefined) return 'Invalid location'
    if (v) {
      const rx = buildSafeRegex(v, { maxLen: 128 })
      if (rx) {
        const spaces = await Space.find({
          project: projectObjectId,
          $or: [{ title: { $regex: rx } }, { tag: { $regex: rx } }],
        }).select('_id').limit(500).lean()
        const ids = Array.isArray(spaces) ? spaces.map((s) => s && s._id).filter(Boolean) : []
        if (ids.length === 0) and.push({ _id: { $in: [] } })
        else {
          and.push({
            $or: [
              { spaceId: { $in: ids } },
              { space: { $in: ids } },
            ],
          })
        }
      }
    }
  }

  if (query.responsible !== undefined) {
    const v = normalizeOptionalFilterString(query.responsible, { maxLen: 128, allowAll: false })
    if (v === undefined) return 'Invalid responsible'
    if (v) {
      const rx = buildSafeRegex(v, { maxLen: 128 })
      if (rx) and.push({ responsible: { $regex: rx } })
    }
  }

  if (query.checklistResponsible !== undefined) {
    const v = normalizeOptionalFilterString(query.checklistResponsible, { maxLen: 128, allowAll: false })
    if (v === undefined) return 'Invalid checklistResponsible'
    if (v) {
      const rx = buildExactRegex(v, { maxLen: 128 })
      if (rx) and.push({ 'checklists.responsible': { $regex: rx } })
    }
  }

  if (query.tags !== undefined) {
    const rxs = parseTagsFilter(query.tags)
    if (rxs === null) return 'Invalid tags'
    if (rxs.length) and.push({ tags: { $in: rxs } })
  }

  if (query.installationDateFrom !== undefined || query.installationDateTo !== undefined) {
    const from = normalizeIsoDateOnly(query.installationDateFrom)
    const to = normalizeIsoDateOnly(query.installationDateTo)
    if (from === undefined || to === undefined) return 'Invalid installationDate range'
    const cond = {}
    if (from) cond.$gte = isoDateOnlyStartUtc(from)
    if (to) cond.$lt = isoDateOnlyNextDayStartUtc(to)
    if (Object.keys(cond).length) and.push({ installationDate: cond })
  }

  if (query.testDateFrom !== undefined || query.testDateTo !== undefined) {
    const from = normalizeIsoDateOnly(query.testDateFrom)
    const to = normalizeIsoDateOnly(query.testDateTo)
    if (from === undefined || to === undefined) return 'Invalid testDate range'
    const cond = {}
    if (from) cond.$gte = isoDateOnlyStartUtc(from)
    if (to) cond.$lt = isoDateOnlyNextDayStartUtc(to)
    if (Object.keys(cond).length) and.push({ testDate: cond })
  }

  if (and.length) mergeAnd(filter, and)
  return null
}

// multer memory storage for small images
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 250 * 1024 } });
const uploadDocs = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const uploadLimiter = rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'uploads' })

async function loadEquipmentProjectId(req, res, next) {
  try {
    const id = String(req.params.id || '').trim()
    if (!id) return res.status(400).send({ error: 'Equipment id is required' })
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).send({ error: 'Invalid equipment id' })
    const equipment = await Equipment.findById(id).select('projectId').lean()
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' })
    req.query = { ...(req.query || {}), projectId: String(equipment.projectId) }
    req.body = req.body || {}
    if (!req.body.projectId) req.body.projectId = equipment.projectId
    return next()
  } catch (e) {
    return sendServerError(res, e, 'Failed to resolve equipment project')
  }
}

function pickEquipmentPayload(source) {
  const body = source || {}
  const out = {}
  const allowed = [
    'number',
    'tag',
    'title',
    'type',
    'system',
    'responsible',
    'template',
    'status',
    'attributes',
    'description',
    'spaceId',
    'orderDate',
    'installationDate',
    'balanceDate',
    'testDate',
    'projectId',
    'checklists',
    'functionalTests',
    'fptSignatures',
    'components',
    'images',
    'history',
    'labels',
    'tags',
    'metadata',
    'reportSettings',
  ]
  for (const k of allowed) {
    if (body[k] !== undefined) out[k] = body[k]
  }
  return out
}

const ALLOWED_DOC_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/zip',
]);

function ensureDir(p) { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }) }
function getBackendBaseUrl(req) {
  const envBase = process.env.BACKEND_URL;
  if (envBase) return envBase.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.get('host') || `localhost:${process.env.PORT || 4242}`;
  return `${proto}://${host}`;
}

// runMiddleware extracted to ../middleware/runMiddleware.js

// Create a new equipment
router.post(
  '/',
  auth,
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requirePermission('equipment.create', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('equipment'),
  enforceLimit('equipment', async (projectId) => Equipment.countDocuments({ projectId })),
  async (req, res) => {
  try {
    const payload = pickEquipmentPayload(req.body)
    // Disallow clients from setting heavy media arrays on create; use upload endpoints.
    delete payload.photos
    delete payload.attachments
    delete payload.issues
    delete payload.logs

    if (typeof payload.description === 'string') {
      payload.description = sanitizeHtml(String(payload.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof payload.labels === 'string') {
      payload.labels = sanitizeHtml(String(payload.labels), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof payload.metadata === 'string') {
      payload.metadata = sanitizeHtml(String(payload.metadata), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // Accept a client-supplied _id for offline creates (idempotent replay).
    const cid = await applyClientId(Equipment, req, payload.projectId);
    if (cid.handled) return res.status(cid.status).send(cid.body);
    if (cid.id) payload._id = cid.id;

    const equipment = new Equipment(payload);
    await equipment.save();

    // Add equipment to the corresponding project
    // const project = await Project.findById(equipment.projectId);
    // project.equipment.push(equipment._id);
    // await project.save();

    res.status(201).send(equipment);
  } catch (error) {
    console.error('[equipment] create error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to create equipment' });
  }
});

function toPlainEquipment(doc) {
  if (!doc) return doc
  const e = (typeof doc.toObject === 'function') ? doc.toObject() : JSON.parse(JSON.stringify(doc))
  // Backward compatibility: parse stringified JSON fields
  if (typeof e.checklists === 'string') {
    try { e.checklists = JSON.parse(e.checklists) } catch { e.checklists = [] }
  }
  if (!Array.isArray(e.checklists)) e.checklists = []
  if (typeof e.functionalTests === 'string') {
    try { e.functionalTests = JSON.parse(e.functionalTests) } catch { e.functionalTests = [] }
  }
  if (!Array.isArray(e.functionalTests)) e.functionalTests = []
  // Back-compat: signatures may be stored as stringified JSON in some records
  if (typeof e.fptSignatures === 'string') {
    try { e.fptSignatures = JSON.parse(e.fptSignatures) } catch { e.fptSignatures = [] }
  }
  if (!Array.isArray(e.fptSignatures)) e.fptSignatures = []
  return e
}

function normalizeMixedJsonArray(value) {
  if (value === undefined) return undefined
  let v = value
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { return null }
  }
  if (!Array.isArray(v)) return null
  return v
}

function answersEqual(a, b) {
  if (a === b) return true
  if (a === null || a === undefined) return (b === null || b === undefined)
  if (b === null || b === undefined) return false
  const ta = typeof a
  const tb = typeof b
  if ((ta !== 'object' && ta !== 'function') && (tb !== 'object' && tb !== 'function')) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function checklistKey(section) {
  if (!section || typeof section !== 'object') return ''
  const id = section._id || section.id
  if (id) return `id:${String(id)}`
  const num = section.number != null ? String(section.number) : ''
  const title = section.title != null ? String(section.title) : ''
  const discipline = section.discipline != null ? String(section.discipline) : ''
  const system = section.system != null ? String(section.system) : ''
  return `k:${num}|${title}|${discipline}|${system}`.toLowerCase()
}

function questionKey(q, idx) {
  if (!q || typeof q !== 'object') return `i:${idx}`
  if (q._id || q.id) return `id:${String(q._id || q.id)}`
  if (q.number != null) return `n:${String(q.number)}`
  if (q.question != null) return `q:${String(q.question)}`
  return `i:${idx}`
}

function findChangedChecklistAnswerSections(existingChecklists, incomingChecklists) {
  const existing = Array.isArray(existingChecklists) ? existingChecklists : []
  const incoming = Array.isArray(incomingChecklists) ? incomingChecklists : []

  const existingByKey = new Map()
  for (const sec of existing) {
    const k = checklistKey(sec)
    if (k) existingByKey.set(k, sec)
  }

  const changed = []
  for (const sec of incoming) {
    const k = checklistKey(sec)
    const prev = (k && existingByKey.has(k)) ? existingByKey.get(k) : null
    const prevQs = prev && Array.isArray(prev.questions) ? prev.questions : []
    const nextQs = sec && Array.isArray(sec.questions) ? sec.questions : []

    if (!nextQs.length) continue

    const prevByKey = new Map()
    for (let i = 0; i < prevQs.length; i++) {
      prevByKey.set(questionKey(prevQs[i], i), prevQs[i])
    }

    let count = 0
    for (let i = 0; i < nextQs.length; i++) {
      const nk = questionKey(nextQs[i], i)
      const oldQ = prevByKey.get(nk)
      const oldA = oldQ ? oldQ.answer : undefined
      const newA = nextQs[i] ? nextQs[i].answer : undefined
      if (!answersEqual(oldA, newA)) count++
    }

    if (count > 0) {
      const prevResp = prev && prev.responsible != null ? String(prev.responsible).trim() : ''
      const nextResp = sec && sec.responsible != null ? String(sec.responsible).trim() : ''
      changed.push({
        key: k,
        responsible: prevResp || nextResp,
        changedAnswers: count,
      })
    }
  }
  return changed
}

async function enforceChecklistAnswerWriteAccess({ req, projectId, existingChecklists, incomingChecklists }) {
  // Global admins bypass.
  const gr = String((req.user && req.user.role) || '').trim().toLowerCase()
  if (['globaladmin', 'superadmin'].includes(gr)) return

  const changed = findChangedChecklistAnswerSections(existingChecklists, incomingChecklists)
  if (!changed.length) return

  const Project = require('../models/project')
  const project = await Project.findById(projectId).select('team').lean()
  if (!project || !Array.isArray(project.team)) {
    const err = new Error('Forbidden')
    err.status = 403
    throw err
  }

  const userId = String(req.user && (req.user._id || req.user.id) || '')
  const userEmail = String(req.user && req.user.email || '').toLowerCase()
  const member = project.team.find((t) => String(t && (t._id || t.id) || '') === userId || String((t && t.email) || '').toLowerCase() === userEmail) || null
  if (!member) {
    const err = new Error('Forbidden')
    err.status = 403
    throw err
  }

  const mr = String(member.role || '').trim().toLowerCase()
  if (mr === 'admin' || mr === 'cxa') return

  // Only project admin/CxA can change a checklist's `responsible` field.
  // This prevents users from reassigning ownership to bypass answer-write restrictions.
  {
    const existing = Array.isArray(existingChecklists) ? existingChecklists : []
    const incoming = Array.isArray(incomingChecklists) ? incomingChecklists : []
    const existingByKey = new Map()
    for (const sec of existing) {
      const k = checklistKey(sec)
      if (k) existingByKey.set(k, sec)
    }
    for (const sec of incoming) {
      const k = checklistKey(sec)
      if (!k) continue
      const prev = existingByKey.get(k) || null
      const prevResp = prev && prev.responsible != null ? String(prev.responsible).trim() : ''
      const nextResp = sec && sec.responsible != null ? String(sec.responsible).trim() : ''
      if (prevResp.toLowerCase() !== nextResp.toLowerCase()) {
        const err = new Error('Only project admins/CxA can change checklist responsible')
        err.status = 403
        throw err
      }
    }
  }

  for (const c of changed) {
    const resp = String(c.responsible || '').trim()
    if (!resp) continue
    const rl = resp.toLowerCase()
    if (rl === mr) continue
    const err = new Error(`Only users with the "${resp}" role (or project admin/CxA) can update answers for this checklist.`)
    err.status = 403
    throw err
  }
}

// Equipment logs: append and read
// GET /api/equipment/:id/logs?limit=200&type=section_created
router.get('/:id/logs', auth, requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const id = req.params.id
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 200))
    const type = req.query.type ? String(req.query.type) : null
    const equipment = await Equipment.findById(id).select('logs').lean()
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' })
    let logs = Array.isArray(equipment.logs) ? equipment.logs.slice() : []
    if (type) logs = logs.filter((e) => e && e.type === type)
    logs.sort((a, b) => {
      const ta = a && a.ts ? new Date(a.ts).getTime() : 0
      const tb = b && b.ts ? new Date(b.ts).getTime() : 0
      return tb - ta
    })
    logs = logs.slice(0, limit)
    return res.status(200).send(logs)
  } catch (err) {
    console.error('get equipment logs error', err)
    return res.status(500).send({ error: 'Failed to load logs' })
  }
})

// POST /api/equipment/:id/logs -> append one log event
router.post('/:id/logs', auth, requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), requirePermission('equipment.update', { projectParam: 'projectId' }), requireActiveProject, async (req, res) => {
  try {
    const id = req.params.id
    const byFallback = req.user ? ([req.user.firstName, req.user.lastName].filter(Boolean).join(' ') || req.user.email || String(req.user._id || req.user.id)) : null
    const event = normalizeLogEvent(req.body, { byFallback })
    if (!event) return res.status(400).send({ error: 'type is required' })
    const updated = await Equipment.findByIdAndUpdate(
      id,
      { $push: { logs: { $each: [event], $slice: -5000 } }, $set: { updatedAt: new Date() } },
      { new: true, projection: { _id: 1 } }
    )
    if (!updated) return res.status(404).send({ error: 'Equipment not found' })
    return res.status(201).send({ ok: true })
  } catch (err) {
    console.error('append equipment log error', err)
    return res.status(500).send({ error: 'Failed to append log' })
  }
})

// Projection for list/light responses (omit heavy fields).
// Includes __v so clients can send it back for optimistic-lock updates.
const LIGHT_FIELDS = 'number tag title type system status projectId spaceId space responsible template orderDate installationDate balanceDate testDate labels tags metadata createdAt updatedAt __v'

function countArrayExpr(field) {
  return { $cond: [{ $isArray: field }, { $size: field }, 0] }
}

function normalizeBoolFlag(value) {
  const s = String(value ?? '').trim().toLowerCase()
  return s === '1' || s === 'true' || s === 'yes' || s === 'y' || s === 'on'
}

function safeLowerExpr(inputExpr) {
  // Defensive cast for legacy/malformed records: $toLower errors on non-strings.
  return {
    $toLower: {
      $convert: {
        input: inputExpr,
        to: 'string',
        onError: '',
        onNull: '',
      },
    },
  }
}

function appendExpr(filter, expr) {
  if (!expr) return
  if (!filter.$expr) {
    filter.$expr = expr
    return
  }
  if (filter.$expr && typeof filter.$expr === 'object' && Array.isArray(filter.$expr.$and)) {
    filter.$expr.$and.push(expr)
    return
  }
  filter.$expr = { $and: [filter.$expr, expr] }
}

function applyHasFilters(filter, query) {
  if (normalizeBoolFlag(query?.hasChecklists)) appendExpr(filter, { $gt: [countArrayExpr('$checklists'), 0] })
  if (normalizeBoolFlag(query?.hasFpt)) appendExpr(filter, { $gt: [countArrayExpr('$functionalTests'), 0] })
  if (normalizeBoolFlag(query?.hasIssues)) appendExpr(filter, { $gt: [countArrayExpr('$issues'), 0] })

  const checklistSystem = normalizeOptionalFilterString(query?.checklistSystem, { maxLen: 64 })
  if (checklistSystem === undefined) return 'Invalid checklistSystem'
  if (checklistSystem) {
    const sysLower = String(checklistSystem).toLowerCase()
    appendExpr(filter, {
      $gt: [
        {
          $size: {
            $filter: {
              input: { $cond: [{ $isArray: '$checklists' }, '$checklists', []] },
              as: 'c',
              cond: { $eq: [safeLowerExpr('$$c.system'), sysLower] },
            },
          },
        },
        0,
      ],
    })
  }
  return null
}

function checklistSystemsExpr() {
  // Extract checklist.system for each checklist section; omit empty values.
  const raw = {
    $map: {
      input: { $cond: [{ $isArray: '$checklists' }, '$checklists', []] },
      as: 'c',
      // Only accept strings; legacy records may store non-string values.
      in: {
        $cond: [
          { $eq: [{ $type: '$$c.system' }, 'string'] },
          { $ifNull: ['$$c.system', null] },
          null,
        ],
      },
    },
  }
  return {
    $filter: {
      input: raw,
      as: 's',
      cond: { $and: [{ $ne: ['$$s', null] }, { $ne: ['$$s', ''] }] },
    },
  }
}

function checklistSystemCountsExpr() {
  const systems = checklistSystemsExpr()
  const unique = { $setUnion: [systems, []] }
  return {
    $map: {
      input: unique,
      as: 'sys',
      in: {
        system: '$$sys',
        count: {
          $size: {
            $filter: {
              input: systems,
              as: 's',
              cond: { $eq: ['$$s', '$$sys'] },
            },
          },
        },
      },
    },
  }
}

async function buildSpaceChainResolver(projectId) {
  const spaces = await Space.find({ project: projectId }).select('_id id title tag parentSpace parent').lean()
  const map = new Map()
  for (const s of spaces) {
    const id = String(s._id || s.id || '')
    if (!id) continue
    map.set(id, { ...s, id })
  }
  const cache = new Map()
  return function chainFor(spaceId) {
    const sid = String(spaceId || '')
    if (!sid) return ''
    if (cache.has(sid)) return cache.get(sid)
    const parts = []
    const seen = new Set()
    let cur = map.get(sid)
    let depth = 0
    while (cur && !seen.has(cur.id) && depth < 25) {
      seen.add(cur.id)
      const title = String(cur.title || cur.tag || '').trim()
      if (title) parts.unshift(title)
      const parentId = cur.parentSpace || cur.parent
      if (!parentId) break
      cur = map.get(String(parentId))
      depth += 1
    }
    const chain = parts.join(' > ')
    cache.set(sid, chain)
    return chain
  }
}

function safeArrayLen(value) {
  return Array.isArray(value) ? value.length : 0
}

function checklistSystemCountsFromChecklists(checklists) {
  if (!Array.isArray(checklists)) return []
  const counts = new Map()
  for (const section of checklists) {
    if (!section || typeof section !== 'object') continue
    const raw = section.system
    if (typeof raw !== 'string') continue
    const system = raw.trim()
    if (!system) continue
    counts.set(system, (counts.get(system) || 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([system, count]) => ({ system, count }))
    .sort((a, b) => String(a.system).localeCompare(String(b.system)))
}

// Project-wide equipment analytics for charts (counts + progress)
router.get('/analytics', auth, requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const projectId = req.query.projectId
    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })
    const projectObjectId = new mongoose.Types.ObjectId(String(projectId))
    const projectMatch = { projectId: projectObjectId }

    const [
      equipmentBySystemAgg,
      equipmentByStatusAgg,
      checklistsBySystemAgg,
      issuesByEquipmentSystemAgg,
      checklistProgressAgg,
      fptProgressAgg,
    ] = await Promise.all([
      Equipment.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$system', 'Unknown'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Equipment.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$status', 'Unknown'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Equipment.aggregate([
        { $match: projectMatch },
        { $project: { checklistsBySystem: checklistSystemCountsExpr() } },
        { $unwind: { path: '$checklistsBySystem', preserveNullAndEmptyArrays: false } },
        { $match: { 'checklistsBySystem.system': { $nin: [null, ''] } } },
        {
          $group: {
            _id: '$checklistsBySystem.system',
            system: { $first: '$checklistsBySystem.system' },
            checklistsCount: { $sum: { $ifNull: ['$checklistsBySystem.count', 0] } },
            equipmentCount: { $sum: 1 },
          },
        },
        { $sort: { system: 1 } },
      ]),
      Equipment.aggregate([
        { $match: projectMatch },
        {
          $project: {
            system: { $ifNull: ['$system', 'Unknown'] },
            issuesCount: countArrayExpr('$issues'),
          },
        },
        { $group: { _id: '$system', system: { $first: '$system' }, issuesCount: { $sum: '$issuesCount' } } },
        { $sort: { system: 1 } },
      ]),
      Equipment.aggregate([
        { $match: projectMatch },
        { $project: { checklists: 1 } },
        { $unwind: { path: '$checklists', preserveNullAndEmptyArrays: true } },
        { $project: { question: '$checklists.questions' } },
        { $unwind: { path: '$question', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: null,
            totalQuestions: { $sum: { $cond: [{ $ne: ['$question', null] }, 1, 0] } },
            answeredQuestions: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ['$question', null] },
                      {
                        $or: [
                          { $eq: ['$question.done', true] },
                          { $eq: ['$question.is_complete', true] },
                          {
                            $and: [
                              { $ne: ['$question.answer', null] },
                              {
                                $ne: [
                                  { $convert: { input: '$question.answer', to: 'string', onError: '', onNull: '' } },
                                  '',
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      Equipment.aggregate([
        { $match: projectMatch },
        { $project: { functionalTests: 1 } },
        { $unwind: { path: '$functionalTests', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: null,
            totalTests: { $sum: { $cond: [{ $ne: ['$functionalTests', null] }, 1, 0] } },
            doneTests: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ['$functionalTests', null] },
                      {
                        $or: [
                          { $eq: ['$functionalTests.pass', true] },
                          { $eq: ['$functionalTests.pass', false] },
                          { $eq: ['$functionalTests.done', true] },
                          { $eq: ['$functionalTests.is_complete', true] },
                          {
                            $and: [
                              { $ne: ['$functionalTests.answer', null] },
                              {
                                $ne: [
                                  { $convert: { input: '$functionalTests.answer', to: 'string', onError: '', onNull: '' } },
                                  '',
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            passTests: { $sum: { $cond: [{ $eq: ['$functionalTests.pass', true] }, 1, 0] } },
            failTests: { $sum: { $cond: [{ $eq: ['$functionalTests.pass', false] }, 1, 0] } },
          },
        },
      ]),
    ])

    const equipmentBySystem = Array.isArray(equipmentBySystemAgg)
      ? equipmentBySystemAgg.map((x) => ({ name: String(x?._id || 'Unknown'), count: Number(x?.count || 0) }))
      : []
    const equipmentByStatus = Array.isArray(equipmentByStatusAgg)
      ? equipmentByStatusAgg.map((x) => ({ name: String(x?._id || 'Unknown'), count: Number(x?.count || 0) }))
      : []
    const checklistsBySystem = Array.isArray(checklistsBySystemAgg)
      ? checklistsBySystemAgg
          .filter((x) => x && x.system)
          .map((x) => ({
            system: String(x.system),
            checklistsCount: Number(x.checklistsCount || 0),
            equipmentCount: Number(x.equipmentCount || 0),
          }))
      : []
    const issuesByEquipmentSystem = Array.isArray(issuesByEquipmentSystemAgg)
      ? issuesByEquipmentSystemAgg
          .filter((x) => x && x.system)
          .map((x) => ({ system: String(x.system), issuesCount: Number(x.issuesCount || 0) }))
      : []

    const checklistTotals = (Array.isArray(checklistProgressAgg) && checklistProgressAgg[0]) ? checklistProgressAgg[0] : {}
    const totalQuestions = Number(checklistTotals.totalQuestions || 0)
    const answeredQuestions = Number(checklistTotals.answeredQuestions || 0)
    const checklistProgressPct = totalQuestions ? Math.round((answeredQuestions / totalQuestions) * 100) : 0

    const fptTotals = (Array.isArray(fptProgressAgg) && fptProgressAgg[0]) ? fptProgressAgg[0] : {}
    const totalTests = Number(fptTotals.totalTests || 0)
    const doneTests = Number(fptTotals.doneTests || 0)
    const passTests = Number(fptTotals.passTests || 0)
    const failTests = Number(fptTotals.failTests || 0)
    const fptProgressPct = totalTests ? Math.round((doneTests / totalTests) * 100) : 0

    return res.status(200).send({
      equipmentBySystem,
      equipmentByStatus,
      checklistsBySystem,
      issuesByEquipmentSystem,
      checklistProgress: { answeredQuestions, totalQuestions, pct: checklistProgressPct },
      fptProgress: { doneTests, totalTests, pct: fptProgressPct, passTests, failTests },
    })
  } catch (error) {
    console.error('[equipment] analytics error', error && (error.stack || error.message || error))
    return res.status(500).send({ error: 'Failed to load equipment analytics' })
  }
})

// Open issues per equipment. An issue can be linked from its own assetId or
// equipmentIds, or from the equipment's issue list; it counts once.
async function openIssueCounts(projectId, docs) {
  const issues = await Issue.find({ projectId, status: { $nin: ['Closed', 'closed', 'Canceled', 'Cancelled', 'canceled', 'cancelled'] } })
    .select('_id assetId equipmentIds').lean()
  const open = new Set(issues.map((i) => String(i._id)))
  const byEquipment = new Map(docs.map((d) => [
    String(d._id),
    new Set((Array.isArray(d.issues) ? d.issues : []).map((v) => String((v && v._id) || v)).filter((id) => open.has(id))),
  ]))
  for (const issue of issues) {
    for (const eq of [issue.assetId, ...(issue.equipmentIds || [])]) {
      const found = eq && byEquipment.get(String(eq))
      if (found) found.add(String(issue._id))
    }
  }
  return new Map([...byEquipment].map(([id, set]) => [id, set.size]))
}

// Read all equipment (paginated, filtered, light projection)
// includeDetails=1 (reports) adds description, attributes and openIssuesCount.
router.get('/', auth, requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
		    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
		    const perPage = Math.min(200, Math.max(1, parseInt(req.query.perPage, 10) || 25))
		    const sortBy = normalizeSortBy(req.query.sortBy, LIST_SORT_FIELDS, 'updatedAt')
		    const sortDir = normalizeSortDir(req.query.sortDir)
		    const projectId = req.query.projectId
		    const includeFacets = String(req.query.includeFacets || '').toLowerCase() === 'true' || String(req.query.includeFacets || '') === '1'

    const includeDetails = String(req.query.includeDetails || '') === '1'
    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })

    const projectObjectId = new mongoose.Types.ObjectId(String(projectId))
    const filter = { projectId: projectObjectId }
    const hasErr = applyHasFilters(filter, req.query)
    if (hasErr) return res.status(400).send({ error: hasErr })
    const filtersErr = await applyEquipmentListFilters({ filter, query: req.query, projectObjectId })
    if (filtersErr) return res.status(400).send({ error: filtersErr })

    const totalAll = await Equipment.countDocuments({ projectId: projectObjectId })
    const total = await Equipment.countDocuments(filter)

    // Avoid complex aggregation operators here; compute derived fields in JS for compatibility and robustness.
    const docs = await Equipment.find(filter)
      .sort({ [sortBy]: sortDir, _id: sortDir })
      .skip((page - 1) * perPage)
      .limit(perPage)
      .select(`${LIGHT_FIELDS} issues checklists functionalTests${includeDetails ? ' description attributes' : ''}`)
      .lean()
    const openIssues = includeDetails ? await openIssueCounts(projectObjectId, docs) : null

    const items = []
    for (const it of (docs || [])) {
      const out = { ...(it || {}) }
      out.issuesCount = safeArrayLen(out.issues)
      if (openIssues) out.openIssuesCount = openIssues.get(String(out._id)) || 0
      out.checklistsCount = safeArrayLen(out.checklists)
      out.fptCount = safeArrayLen(out.functionalTests)
      out.checklistsBySystem = checklistSystemCountsFromChecklists(out.checklists)
      delete out.issues
      delete out.checklists
      delete out.functionalTests
      items.push(out)
    }
    for (const it of items) {
      if (Array.isArray(it.checklistsBySystem)) {
        it.checklistsBySystem = it.checklistsBySystem
          .filter((x) => x && x.system && Number(x.count) > 0)
          .sort((a, b) => String(a.system).localeCompare(String(b.system)))
      } else {
        it.checklistsBySystem = []
      }
    }
    // Enrich with space breadcrumb chains (server-side to avoid extra client lookups)
    let spaceChainFor = null
    if (items.some(it => it.spaceId)) {
      try {
        spaceChainFor = await buildSpaceChainResolver(projectObjectId)
      } catch (e) {
        spaceChainFor = null
      }
    }
    if (spaceChainFor) {
      for (const it of items) {
        if (!it) continue
        const sid = it.spaceId || it.space
        if (sid) it.spaceChain = spaceChainFor(sid)
      }
    }
    let facets = {}
    if (includeFacets) {
      // Facets should reflect the entire project (not just the current page or search filter)
      // If a facet aggregation fails for any reason, degrade gracefully (items still load).
      try {
        const projectMatch = { projectId: projectObjectId }
        const aggTypes = await Equipment.aggregate([
          { $match: projectMatch },
          { $group: { _id: '$type', count: { $sum: 1 } } },
        ])
        const aggStatuses = await Equipment.aggregate([
          { $match: projectMatch },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        const aggSystems = await Equipment.aggregate([
          { $match: projectMatch },
          { $group: { _id: '$system', count: { $sum: 1 } } },
        ])
        const aggChecklistCounts = await Equipment.aggregate([
          { $match: projectMatch },
          {
            $project: {
              checklistsCount: countArrayExpr('$checklists'),
              checklistsBySystem: checklistSystemCountsExpr(),
            },
          },
          {
            $facet: {
              total: [
                { $group: { _id: null, count: { $sum: '$checklistsCount' } } },
              ],
              systems: [
                { $unwind: '$checklistsBySystem' },
                {
                  $group: {
                    _id: safeLowerExpr('$checklistsBySystem.system'),
                    system: {
                      $first: {
                        $convert: {
                          input: '$checklistsBySystem.system',
                          to: 'string',
                          onError: null,
                          onNull: null,
                        },
                      },
                    },
                    count: { $sum: { $ifNull: ['$checklistsBySystem.count', 0] } },
                  },
                },
                { $match: { system: { $nin: [null, ''] } } },
                { $sort: { system: 1 } },
              ],
            },
          },
        ])
        const checklistsTotalCount = Number(aggChecklistCounts?.[0]?.total?.[0]?.count || 0)
        const checklistSystems = Array.isArray(aggChecklistCounts?.[0]?.systems)
          ? aggChecklistCounts[0].systems
              .filter((x) => x && x.system && Number(x.count) > 0)
              .map((x) => ({ system: x.system, count: Number(x.count) || 0 }))
          : []

        const aggCounts = await Equipment.aggregate([
          { $match: projectMatch },
          {
            $project: {
              issuesCount: countArrayExpr('$issues'),
              fptCount: countArrayExpr('$functionalTests'),
            },
          },
          {
            $group: {
              _id: null,
              issuesTotalCount: { $sum: '$issuesCount' },
              fptTotalCount: { $sum: '$fptCount' },
            },
          },
        ])
        const issuesTotalCount = Number(aggCounts?.[0]?.issuesTotalCount || 0)
        const fptTotalCount = Number(aggCounts?.[0]?.fptTotalCount || 0)
        facets = {
          types: aggTypes.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
          statuses: aggStatuses.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
          systems: aggSystems.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
          checklistsTotalCount,
          checklistSystems,
          issuesTotalCount,
          fptTotalCount,
        }
      } catch (e) {
        console.error('[equipment] facets error', e && (e.stack || e.message || e))
        facets = {}
      }
    }

    res.status(200).send({ items, total, totalAll, ...facets })
  } catch (error) {
    console.error('[equipment] list error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to list equipment' });
  }
});

// Export equipment as XLSX (all records matching filters for a project)
router.get('/export', auth, requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const projectId = req.query.projectId
    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })
    const format = String(req.query.format || 'xlsx').toLowerCase()
    if (format && format !== 'xlsx') return res.status(400).send({ error: 'Only XLSX export is supported' })
    const projectObjectId = new mongoose.Types.ObjectId(String(projectId))
    const filter = { projectId: projectObjectId }
    const hasErr = applyHasFilters(filter, req.query)
    if (hasErr) return res.status(400).send({ error: hasErr })
    const filtersErr = await applyEquipmentListFilters({ filter, query: req.query, projectObjectId })
    if (filtersErr) return res.status(400).send({ error: filtersErr })
    const items = await Equipment.find(filter).lean()
    const records = items.map(toPlainEquipment)

    // XLSX is the only supported export format.
    {
      const wb = XLSX.utils.book_new()

      const toIsoDateOnly = (v) => {
        if (!v) return ''
        try {
          const d = v instanceof Date ? v : new Date(v)
          if (!d || isNaN(d.getTime())) return ''
          return d.toISOString().slice(0, 10)
        } catch (_) {
          return ''
        }
      }

      const asStr = (v) => (v === undefined || v === null) ? '' : String(v)

      const normalizeKv = (arrOrObj) => {
        if (!arrOrObj) return []
        if (Array.isArray(arrOrObj)) {
          return arrOrObj
            .map((x) => ({ key: asStr(x && (x.key ?? x.title)).trim(), value: asStr(x && x.value) }))
            .filter((x) => x.key)
        }
        if (typeof arrOrObj === 'object') {
          return Object.keys(arrOrObj).map((k) => ({ key: asStr(k).trim(), value: asStr(arrOrObj[k]) }))
            .filter((x) => x.key)
        }
        return []
      }

      const equipmentRows = records.map((r) => ({
        id: asStr(r._id || r.id || ''),
        tag: asStr(r.tag || ''),
        type: asStr(r.type || ''),
        title: asStr(r.title || ''),
        system: asStr(r.system || ''),
        status: asStr(r.status || ''),
        spaceId: asStr(r.spaceId || r.space || ''),
        responsible: asStr(r.responsible || ''),
        orderDate: toIsoDateOnly(r.orderDate),
        installationDate: toIsoDateOnly(r.installationDate),
        balanceDate: toIsoDateOnly(r.balanceDate),
        testDate: toIsoDateOnly(r.testDate),
        tags: Array.isArray(r.tags) ? r.tags.map((t) => asStr(t).trim()).filter(Boolean).join(', ') : '',
        description: asStr(r.description || ''),
        template: asStr(r.template || ''),
        projectId: asStr(r.projectId || ''),
      }))
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(equipmentRows), 'Equipment')

      const attrRows = []
      const compRows = []
      const checklistQuestionRows = []
      const fptRows = []

      for (const r of records) {
        const tag = asStr(r.tag || '').trim()
        if (!tag) continue

        const attrs = normalizeKv(r.attributes || (r.metadata && r.metadata.attributes))
        for (const a of attrs) {
          attrRows.push({ equipmentTag: tag, key: a.key, value: asStr(a.value) })
        }

        const comps = Array.isArray(r.components) ? r.components : []
        for (let ci = 0; ci < comps.length; ci++) {
          const c = comps[ci] || {}
          const cattrs = normalizeKv(c.attributes)
          const attrsText = cattrs.length
            ? cattrs
              .map((ca) => {
                const k = asStr(ca.key || '').trim()
                const v = asStr(ca.value)
                return k ? `${k}: ${v}` : ''
              })
              .filter(Boolean)
              .join('\n')
            : ''
          compRows.push({
            equipmentTag: tag,
            componentIndex: ci,
            componentTag: asStr(c.tag || ''),
            type: asStr(c.type || ''),
            title: asStr(c.title || ''),
            status: asStr(c.status || ''),
            notes: asStr(c.notes || ''),
            Attributes: attrsText,
          })
        }

        const sections = Array.isArray(r.checklists) ? r.checklists : []
        for (let si = 0; si < sections.length; si++) {
          const sec = sections[si] || {}
          const questions = Array.isArray(sec.questions) ? sec.questions : []

          const safeHeaderCell = (v) => asStr(v).replace(/\r?\n/g, ' ').replace(/\|/g, '¦').trim()
          const safeValueCell = (v) => {
            const raw = (v === undefined || v === null) ? '' : asStr(v)
            return raw.replace(/\r?\n/g, '\\n').replace(/\|/g, '¦')
          }
          const formatQuestionsPipeTable = (qList) => {
            if (!Array.isArray(qList) || qList.length === 0) return ''
            const cols = [
              { name: 'Number', key: 'number' },
              { name: 'Question', key: 'question_text' },
              { name: 'Answer', key: 'answer' },
              { name: 'Notes', key: 'notes' },
              { name: 'CX Answer', key: 'cx_answer' },
              { name: 'OPR Item Ids', key: 'oprItemIds' },
            ]

            const headerParts = ['#']
            for (const c of cols) {
              headerParts.push(`${safeHeaderCell(c.name)} [${safeHeaderCell(c.key)}]`)
            }
            const lines = [headerParts.join(' | ')]

            for (let qi = 0; qi < qList.length; qi++) {
              const q = qList[qi] || {}
              const oprIds = Array.isArray(q.oprItemIds) ? q.oprItemIds.map((x) => asStr(x).trim()).filter(Boolean) : []
              const parts = [String(qi + 1)]
              parts.push(safeValueCell(q.number ?? ''))
              parts.push(safeValueCell(q.question_text || ''))
              parts.push(safeValueCell(q.answer || ''))
              parts.push(safeValueCell(q.notes || ''))
              parts.push(safeValueCell(q.cx_answer || ''))
              parts.push(safeValueCell(oprIds.join(', ')))
              lines.push(parts.join(' | '))
            }

            return lines.join('\n')
          }

          checklistQuestionRows.push({
            equipmentTag: tag,
            checklistIndex: si,
            checklistNumber: sec.number ?? '',
            checklistTitle: asStr(sec.title || ''),
            checklistType: asStr(sec.type || ''),
            checklistSystem: asStr(sec.system || ''),
            checklistResponsible: asStr(sec.responsible || ''),
            Questions: formatQuestionsPipeTable(questions),
          })
        }

        const tests = Array.isArray(r.functionalTests) ? r.functionalTests : []
        for (let ti = 0; ti < tests.length; ti++) {
          const t = tests[ti] || {}
          const oprIds = Array.isArray(t.oprItemIds) ? t.oprItemIds.map((x) => asStr(x).trim()).filter(Boolean) : []
          const base = {
            equipmentTag: tag,
            functionalTestIndex: ti,
            functionalTestNumber: t.number ?? '',
            kind: asStr(t.kind || ''),
            name: asStr(t.name || ''),
            pass: t.pass === true ? 'pass' : (t.pass === false ? 'fail' : (asStr(t.pass || '') || '')),
            notes: asStr(t.notes || ''),
            description: asStr(t.description || ''),
            oprItemIds: oprIds.join(', '),
          }

          const table = (t && typeof t === 'object') ? t.table : null
          const cols = Array.isArray(table && table.columns) ? table.columns : []
          const rows = Array.isArray(table && table.rows) ? table.rows : []
          const safeHeaderCell = (v) => asStr(v).replace(/\r?\n/g, ' ').replace(/\|/g, '¦').trim()
          const safeValueCell = (v) => {
            const raw = (v === undefined || v === null) ? '' : asStr(v)
            return raw.replace(/\r?\n/g, '\\n').replace(/\|/g, '¦')
          }
          const formatResultsPipeTable = (columns, rowList) => {
            if (!Array.isArray(columns) || columns.length === 0) return ''
            if (!Array.isArray(rowList) || rowList.length === 0) return ''

            const headerParts = ['#']
            const colMeta = []
            for (let ci = 0; ci < columns.length; ci++) {
              const col = columns[ci] || {}
              const key = asStr(col.key).trim()
              if (!key) continue
              const name = asStr(col.name).trim()
              const headerName = safeHeaderCell(name || key)
              const headerKey = safeHeaderCell(key)
              headerParts.push(`${headerName} [${headerKey}]`)
              colMeta.push({ key, name })
            }
            if (colMeta.length === 0) return ''

            const lines = [headerParts.join(' | ')]
            for (let ri = 0; ri < rowList.length; ri++) {
              const row = rowList[ri] || {}
              const parts = [String(ri + 1)]
              for (const c of colMeta) {
                parts.push(safeValueCell(row[c.key]))
              }
              lines.push(parts.join(' | '))
            }
            return lines.join('\n')
          }

          const resultsText = formatResultsPipeTable(cols, rows)

          const steps = Array.isArray(t.rows) ? t.rows : []
          if (steps.length) {
            for (let si = 0; si < steps.length; si++) {
              const s = steps[si] || {}
              fptRows.push({
                ...base,
                stepIndex: si,
                step: asStr(s.step || ''),
                expected: asStr(s.expected || ''),
                actual: asStr(s.actual || ''),
                rowPass: s.pass === true ? 'pass' : (s.pass === false ? 'fail' : ''),
                rowNotes: asStr(s.notes || ''),
                results: si === 0 ? resultsText : '',
              })
            }
          } else {
            // Emit at least one row per functional test so metadata is still editable.
            fptRows.push({
              ...base,
              stepIndex: '',
              step: '',
              expected: '',
              actual: '',
              results: resultsText,
            })
          }
        }
      }

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(attrRows), 'Attributes')
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(compRows), 'Components')
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(checklistQuestionRows), 'Checklists')
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(fptRows), 'FunctionalTests')

      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', 'attachment; filename="equipment-export.xlsx"')
      return res.status(200).send(buf)
    }
  } catch (error) {
    console.error('[equipment/export] error', error)
    return res.status(500).send({ error: 'Failed to export equipment' })
  }
})

// Read all equipment by project ID (light projection)
router.get('/project/:projectId', auth, requireObjectIdParam('projectId'), requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const filter = { projectId: new mongoose.Types.ObjectId(String(req.params.projectId)) }
    const hasErr = applyHasFilters(filter, req.query)
    if (hasErr) return res.status(400).send({ error: hasErr })
    if (req.query.search) {
      const rx = buildSafeRegex(req.query.search, { maxLen: 128 })
      if (rx) filter.$or = [
        { tag: { $regex: rx } },
        { title: { $regex: rx } },
        { type: { $regex: rx } },
        { system: { $regex: rx } },
      ]
    }
    if (req.query.status) filter.status = req.query.status
    const equipment = await Equipment.aggregate([
      { $match: filter },
      { $sort: { updatedAt: -1, _id: -1 } },
      {
        $project: {
          ...LIGHT_FIELDS.split(' ').reduce((acc, k) => { acc[k] = 1; return acc }, {}),
          issuesCount: countArrayExpr('$issues'),
          checklistsCount: countArrayExpr('$checklists'),
          checklistsBySystem: checklistSystemCountsExpr(),
          fptCount: countArrayExpr('$functionalTests'),
        },
      },
    ])
    for (const it of equipment) {
      if (Array.isArray(it.checklistsBySystem)) {
        it.checklistsBySystem = it.checklistsBySystem
          .filter((x) => x && x.system && Number(x.count) > 0)
          .sort((a, b) => String(a.system).localeCompare(String(b.system)))
      } else {
        it.checklistsBySystem = []
      }
    }
    res.status(200).send(equipment);
  } catch (error) {
    console.error('[equipment] get error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load equipment' });
  }
});

// Read a single equipment by ID (supports light/includePhotos)
router.get('/:id', auth, requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), requirePermission('equipment.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const isLight = String(req.query.light || '').toLowerCase() === 'true' || String(req.query.light || '') === '1'
    const includePhotos = String(req.query.includePhotos || '').toLowerCase() === 'true' || String(req.query.includePhotos || '') === '1'
    let query = Equipment.findById(req.params.id)
    if (isLight) {
      const sel = includePhotos ? `${LIGHT_FIELDS} photos` : LIGHT_FIELDS
      query = query.select(sel)
    } else if (!includePhotos) {
      // Exclude heavy photo blobs, but keep functional tests/signatures for edit screens
      query = query.select('-photos.data -photos.size -photos.contentType -checklists -components -attachments -logs')
    }
    const equipment = await query.lean()
    if (!equipment) {
      return res.status(404).send();
    }

    // Include doc-backed counts for Azure Photos/Attachments tabs.
    // These folders are created lazily by the UI, so missing folder => count 0.
    const projectId = String(req.query.projectId || equipment.projectId || '')
    const equipmentId = String(req.params.id || '')
    const photosPath = `Photos/Equipment/${equipmentId}`
    const attachmentsPath = `Attachments/Equipment/${equipmentId}`

    const [photosFolder, attachmentsFolder] = await Promise.all([
      DocFolder.findOne({ projectId, deletedAt: null, path: photosPath }).select('_id').lean(),
      DocFolder.findOne({ projectId, deletedAt: null, path: attachmentsPath }).select('_id').lean(),
    ])

    const [docsPhotosCount, docsAttachmentsCount] = await Promise.all([
      photosFolder
        ? DocFile.countDocuments({ projectId, folderId: photosFolder._id, status: { $ne: 'deleted' }, contentType: /^image\// })
        : 0,
      attachmentsFolder
        ? DocFile.countDocuments({ projectId, folderId: attachmentsFolder._id, status: { $ne: 'deleted' } })
        : 0,
    ])

    res.status(200).send({
      ...toPlainEquipment(equipment),
      docsPhotosCount: Number(docsPhotosCount || 0),
      docsAttachmentsCount: Number(docsAttachmentsCount || 0),
    });
  } catch (error) {
    console.error('[equipment] list by project error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load equipment' });
  }
});

// Update equipment by ID
router.patch('/:id', auth, requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), async (req, res) => {
  try {
    const incoming = pickEquipmentPayload(req.body)
    // Never allow changing ownership or heavy arrays via generic patch
    delete incoming.projectId
    delete incoming.photos
    delete incoming.attachments
    if (req.body && req.body.issues !== undefined) incoming.issues = req.body.issues
    delete incoming.logs

    if (typeof incoming.description === 'string') {
      incoming.description = sanitizeHtml(String(incoming.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.labels === 'string') {
      incoming.labels = sanitizeHtml(String(incoming.labels), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.metadata === 'string') {
      incoming.metadata = sanitizeHtml(String(incoming.metadata), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // Load equipment to determine project for RBAC/subscription checks
    const equipment = await Equipment.findById(req.params.id);
    if (!equipment) return res.status(404).send();

    req.body = req.body || {};
    req.body.projectId = equipment.projectId;

    // Permission model:
    // - Updating equipment metadata requires `equipment.update`
    // - Updating embedded checklists requires `equipment.checklists.update`
    // - Updating embedded functional tests/signatures requires `equipment.functionalTests.update`
    const wantsChecklists = Object.prototype.hasOwnProperty.call(incoming, 'checklists')
    const wantsFunctionalTests = Object.prototype.hasOwnProperty.call(incoming, 'functionalTests')
    const wantsFptSignatures = Object.prototype.hasOwnProperty.call(incoming, 'fptSignatures')
    const wantsFpt = wantsFunctionalTests || wantsFptSignatures

    const otherKeys = Object.keys(incoming || {}).filter((k) => !['checklists', 'functionalTests', 'fptSignatures'].includes(k))
    if (!wantsChecklists && !wantsFpt && otherKeys.length === 0) {
      return res.status(400).send({ error: 'No fields to update' })
    }

    if (wantsChecklists) {
      await runMiddleware(req, res, requirePermission('equipment.checklists.update', { projectParam: 'projectId' }))
    }
    if (wantsFpt) {
      await runMiddleware(req, res, requirePermission('equipment.functionalTests.update', { projectParam: 'projectId' }))
    }
    if (otherKeys.length) {
      await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }))
    }
    await runMiddleware(req, res, requireActiveProject)

    // Normalize checklists payload and enforce responsible-role rules for answer changes.
    if (wantsChecklists) {
      const normalized = normalizeMixedJsonArray(incoming.checklists)
      if (normalized === null) return res.status(400).send({ error: 'Invalid checklists' })
      incoming.checklists = normalized

      // Validate OPR item links within checklist questions (optional)
      try {
        const all = new Set()
        for (const sec of incoming.checklists) {
          if (!sec || typeof sec !== 'object') continue
          const questions = Array.isArray(sec.questions) ? sec.questions : []
          for (const q of questions) {
            if (!q || typeof q !== 'object') continue
            const normalizedIds = normalizeObjectIdList(q.oprItemIds, { max: 25 })
            if (normalizedIds === null) return res.status(400).send({ error: 'Invalid oprItemIds in checklists' })
            if (normalizedIds === undefined) continue
            q.oprItemIds = normalizedIds
            for (const id of normalizedIds) all.add(id)
          }
        }
        if (all.size) {
          const oprValidation = await validateOprItemIds({ projectId: equipment.projectId, oprItemIds: Array.from(all) })
          if (oprValidation.error) return res.status(400).send({ error: oprValidation.error })
        }
      } catch (e) {
        return res.status(400).send({ error: 'Invalid oprItemIds in checklists' })
      }

      const existingPlain = toPlainEquipment(equipment)
      try {
        await enforceChecklistAnswerWriteAccess({
          req,
          projectId: equipment.projectId,
          existingChecklists: existingPlain && existingPlain.checklists,
          incomingChecklists: incoming.checklists,
        })
      } catch (e) {
        const status = e && e.status ? Number(e.status) : 403
        return res.status(status).send({ error: e && e.message ? String(e.message) : 'Forbidden' })
      }
    }

    // Validate OPR item links within functional tests (optional)
    if (incoming && Array.isArray(incoming.functionalTests)) {
      const all = new Set()
      for (const t of incoming.functionalTests) {
        if (!t || typeof t !== 'object') continue
        const normalized = normalizeObjectIdList(t.oprItemIds, { max: 25 })
        if (normalized === null) return res.status(400).send({ error: 'Invalid oprItemIds in functional tests' })
        if (normalized === undefined) continue
        t.oprItemIds = normalized
        for (const id of normalized) all.add(id)
      }
      if (all.size) {
        const oprValidation = await validateOprItemIds({ projectId: equipment.projectId, oprItemIds: Array.from(all) })
        if (oprValidation.error) return res.status(400).send({ error: oprValidation.error })
      }
    }

    // Server-side validation: ensure fptSignatures does not contain duplicate createdBy entries
    if (incoming && Array.isArray(incoming.fptSignatures)) {
      const seen = new Set()
      for (const s of incoming.fptSignatures) {
        if (s && s.createdBy) {
          const id = String(s.createdBy)
          if (seen.has(id)) return res.status(400).send({ error: 'Duplicate signature for the same user is not allowed' })
          seen.add(id)
        }
      }
    }

    if (incoming.issues !== undefined) {
      incoming.issues = await resolveLinkedIssues(incoming.issues, equipment.issues, equipment.projectId)
    }

    // Opt-in optimistic locking — see utils/optimisticLock.js. Critical
    // here because equipment carries the heaviest embedded payloads
    // (checklists, functionalTests, fptSignatures) where a silent
    // last-write-wins loses the most user work.
    const expectedVersion = readExpectedVersion(req);
    const result = await applyOptimisticUpdate(
      Equipment, req.params.id, incoming, expectedVersion,
      { new: true, runValidators: true }
    );
    if (result.notFound) return res.status(404).send();
    if (result.conflict) return sendConflict(res, result.current);
    res.status(200).send(toPlainEquipment(result.updated));
  } catch (error) {
    console.error('[equipment] update error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to update equipment' });
  }
});

// Upload photos for an equipment (multipart/form-data)
router.post('/:id/photos', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), uploadLimiter, upload.array('photos', 16), async (req, res) => {
  try {
    const equipment = await Equipment.findById(req.params.id);
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' });

    // attach projectId for RBAC/subscription checks
    req.body = req.body || {};
    req.body.projectId = equipment.projectId;

    await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const existingCount = Array.isArray(equipment.photos) ? equipment.photos.length : 0;
    const incomingFiles = Array.isArray(req.files) ? req.files : [];
    if (existingCount + incomingFiles.length > 16) {
      return res.status(400).send({ error: 'Total photos would exceed maximum of 16' });
    }

    for (const file of incomingFiles) {
      if (!file.mimetype.startsWith('image/')) {
        return res.status(400).send({ error: 'Only image files are allowed' });
      }
      if (file.size > 250 * 1024) {
        return res.status(400).send({ error: `File ${file.originalname} exceeds 250KB` });
      }
      const b64 = file.buffer.toString('base64');
      const uploader = req.user || {};
      const uploadedByName = [uploader.firstName, uploader.lastName].filter(Boolean).join(' ') || uploader.email || ''
      const uploadedByAvatar = uploader.avatar || (uploader.contact && uploader.contact.avatar) || ''
      equipment.photos = Array.isArray(equipment.photos) ? equipment.photos : []
      equipment.photos.push({
        filename: file.originalname,
        data: `data:${file.mimetype};base64,${b64}`,
        contentType: file.mimetype,
        size: file.size,
        uploadedBy: req.user ? req.user._id : undefined,
        uploadedByName,
        uploadedByAvatar,
        caption: '',
        createdAt: new Date(),
      });
    }

    await equipment.save();
    res.status(200).send(toPlainEquipment(equipment));
  } catch (error) {
    console.error('[equipment] upload photos error', error);
    res.status(500).send({ error: 'Upload failed' });
  }
});

// Remove a single photo by index
router.delete('/:id/photos/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), loadEquipmentProjectId, requireFeature('equipment'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10)
    const equipment = await Equipment.findById(req.params.id)
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' })
    // attach projectId for RBAC/subscription checks
    req.body = req.body || {}
    req.body.projectId = equipment.projectId

    await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const arr = Array.isArray(equipment.photos) ? equipment.photos : []
    if (idx >= arr.length) return res.status(400).send({ error: 'Photo index out of range' })
    arr.splice(idx, 1)
    equipment.photos = arr
    await equipment.save()
    res.status(200).send(toPlainEquipment(equipment))
  } catch (error) {
    console.error('[equipment] remove photo error', error)
    res.status(500).send({ error: 'Failed to remove photo' })
  }
})

// Update photo metadata (e.g., caption) by index
router.patch('/:id/photos/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), loadEquipmentProjectId, requireFeature('equipment'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10)
    const equipment = await Equipment.findById(req.params.id)
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' })
    // attach projectId for RBAC/subscription checks
    req.body = req.body || {}
    req.body.projectId = equipment.projectId

    await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const arr = Array.isArray(equipment.photos) ? equipment.photos : []
    if (idx >= arr.length) return res.status(400).send({ error: 'Photo index out of range' })
    if (typeof req.body.caption === 'string') {
      arr[idx].caption = String(req.body.caption).slice(0, 500)
    }
    equipment.photos = arr
    await equipment.save()
    res.status(200).send(toPlainEquipment(equipment))
  } catch (error) {
    console.error('[equipment] update photo meta error', error)
    res.status(500).send({ error: 'Failed to update photo' })
  }
})

// Delete equipment by ID
router.delete('/:id', auth, requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), async (req, res) => {
  try {
    const equipment = await Equipment.findById(req.params.id);
    if (!equipment) return res.status(404).send();

    req.body = req.body || {};
    req.body.projectId = equipment.projectId;

    await runMiddleware(req, res, requirePermission('equipment.delete', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    await Equipment.findByIdAndDelete(req.params.id);

    // Remove equipment from the corresponding project (best-effort)
    try {
      const project = await Project.findById(equipment.projectId);
      if (project && Array.isArray(project.equipment)) {
        project.equipment.pull(equipment._id);
        await project.save();
      }
    } catch (_) {}

    // Cascade: pull from Space.equipment[] arrays so spaces don't show ghosts.
    try {
      await cascadeEquipment(equipment._id);
    } catch (cascadeErr) {
      console.warn('[equipment.delete] cascade failed', cascadeErr && cascadeErr.message ? cascadeErr.message : cascadeErr);
    }

    res.status(200).send(toPlainEquipment(equipment));
  } catch (error) {
    console.error('[equipment] report error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to generate equipment report' });
  }
});

// Upload attachments (documents) for equipment
router.post('/:id/attachments', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), loadEquipmentProjectId, requireFeature('equipment'), uploadLimiter, uploadDocs.array('attachments', 16), async (req, res) => {
  try {
    const equipment = await Equipment.findById(req.params.id);
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' });

    // attach projectId for RBAC/subscription checks
    req.body = req.body || {};
    req.body.projectId = equipment.projectId;

    await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const incoming = Array.isArray(req.files) ? req.files : [];
    if (incoming.length === 0) return res.status(400).send({ error: 'No files uploaded' });

    let useS3 = !!process.env.S3_BUCKET;
    const urls = [];
    if (useS3) {
      let S3Client, PutObjectCommand;
      try { ({ S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')); }
      catch (e) { console.warn('[equipment] S3 not installed; falling back to local'); useS3 = false; }
      if (useS3) {
        const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
        for (const f of incoming) {
          if (!ALLOWED_DOC_MIME.has(f.mimetype)) return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
          const key = `equipment/${equipment._id}/${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, Body: f.buffer, ContentType: f.mimetype }));
          const base = process.env.S3_PUBLIC_BASE || `https://${process.env.S3_BUCKET}.s3.amazonaws.com`;
          urls.push({ filename: f.originalname, url: `${base}/${key}`, type: f.mimetype });
        }
      }
    }
    if (!useS3) {
      const dir = path.join(__dirname, '..', 'uploads', 'equipment', String(equipment._id));
      ensureDir(dir);
      for (const f of incoming) {
        if (!ALLOWED_DOC_MIME.has(f.mimetype)) return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
        const safeName = `${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const fullPath = path.join(dir, safeName);
        fs.writeFileSync(fullPath, f.buffer);
        const base = getBackendBaseUrl(req);
        const url = `${base}/uploads/equipment/${equipment._id}/${safeName}`;
        urls.push({ filename: f.originalname, url, type: f.mimetype });
      }
    }

    equipment.attachments = Array.isArray(equipment.attachments) ? equipment.attachments : []
    for (const u of urls) equipment.attachments.push({ filename: u.filename, url: u.url, type: u.type, uploadedBy: req.user ? req.user._id : undefined, createdAt: new Date() });
    await equipment.save();
    res.status(200).send(toPlainEquipment(equipment));
  } catch (error) {
    console.error('[equipment] attachments upload error', error && (error.stack || error.message || error));
    res.status(500).send({ error: 'Upload failed' });
  }
});

// Remove an attachment by index
router.delete('/:id/attachments/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), loadEquipmentProjectId, requireFeature('equipment'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10);
    const equipment = await Equipment.findById(req.params.id);
    if (!equipment) return res.status(404).send({ error: 'Equipment not found' });

    // attach projectId for RBAC/subscription checks
    req.body = req.body || {};
    req.body.projectId = equipment.projectId;

    await runMiddleware(req, res, requirePermission('equipment.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const arr = Array.isArray(equipment.attachments) ? equipment.attachments : [];
    if (idx >= arr.length) return res.status(400).send({ error: 'Attachment index out of range' });
    const [removed] = arr.splice(idx, 1);
    equipment.attachments = arr;
    await equipment.save();

    tryDeleteLocalUpload({ url: removed && removed.url, prefix: 'equipment' })
    res.status(200).send(toPlainEquipment(equipment));
  } catch (error) {
    console.error('[equipment] remove attachment error', error);
    res.status(500).send({ error: 'Failed to remove attachment' });
  }
});

module.exports = router;
