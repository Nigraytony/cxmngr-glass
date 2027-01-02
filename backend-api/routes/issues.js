const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Issue = require('../models/issue');
const DocFolder = require('../models/docFolder')
const DocFile = require('../models/docFile')
const Equipment = require('../models/equipment');
const Project = require('../models/project');
const OprItem = require('../models/oprItem')
const { requireActiveProject } = require('../middleware/subscription');
const { requireFeature, enforceLimit } = require('../middleware/planGuard');
const { auth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { rateLimit } = require('../middleware/rateLimit');
const { requireNotDisabled } = require('../middleware/killSwitch');
const { isObjectId, requireBodyField, requireObjectIdBody, requireObjectIdParam, requireIntParam } = require('../middleware/validate');
const { tryDeleteLocalUpload } = require('../utils/uploads')
const { readExpectedVersion, applyOptimisticUpdate, sendConflict } = require('../utils/optimisticLock')
const { applyClientId } = require('../utils/clientId')
const runMiddleware = require('../middleware/runMiddleware');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const sanitizeHtml = require('sanitize-html');
const { buildSafeRegex } = require('../utils/search')
const { normalizeLogEvent } = require('../utils/logEvent')
const { logCreated, logUpdated, logDeleted, isServerEntry, readLogs, personName } = require('../utils/recordLog')
const { commentsOnly, saveAccess, planComments, addComments } = require('../utils/comments')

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

function normalizeBoolFlag(value) {
  const s = String(value ?? '').trim().toLowerCase()
  return s === '1' || s === 'true' || s === 'yes' || s === 'y' || s === 'on'
}

// Translate UI field names to the schema-canonical names before writing.
// The Issue schema declares `severity` and `assignedTo`; the UI presents
// them as `priority` and `responsible_person`. Without this translation,
// Mongoose strict mode silently drops the unknown keys on write and
// filters/aggregations against the UI names never match.
// The frontend already maps severity→priority and assignedTo→responsible_person
// on read (src/stores/issues.ts:51-54), so responses don't need adjustment.
// --- Issue report redesign Step 2 helpers ---------------------------------
const CLOSING_OUTCOMES = new Set(['verified_closed', 'accepted_as_is'])

function stripHtml(v) {
  return sanitizeHtml(String(v), { allowedTags: [], allowedAttributes: {} }).trim()
}

/** Sanitize the Step 2 text fields in place (plain text only). */
function sanitizeIssueExtras(body) {
  if (!body || typeof body !== 'object') return
  for (const k of ['lifeSafetyNote', 'reference']) {
    if (typeof body[k] === 'string') body[k] = stripHtml(body[k])
  }
  if (body.response && typeof body.response === 'object') {
    for (const k of ['correctiveAction', 'completedDate', 'respondedBy']) {
      if (typeof body.response[k] === 'string') body.response[k] = stripHtml(body.response[k])
    }
  }
  if (body.verification && typeof body.verification === 'object') {
    for (const k of ['outcome', 'verifiedBy', 'verifiedDate', 'notes']) {
      if (typeof body.verification[k] === 'string') body.verification[k] = stripHtml(body.verification[k])
    }
  }
}

/** Normalize + project-validate equipmentIds; returns {error} or {ids}/{}. */
async function validateEquipmentIds(body, projectId) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, 'equipmentIds')) return {}
  const ids = (Array.isArray(body.equipmentIds) ? body.equipmentIds : [])
    .map((v) => String((v && (v._id || v.id)) || v || '').trim())
    .filter((v) => mongoose.Types.ObjectId.isValid(v))
  if (ids.length > 50) return { error: 'Too many equipment links (max 50)' }
  if (ids.length) {
    const Equipment = require('../models/equipment')
    const count = await Equipment.countDocuments({ _id: { $in: ids }, projectId })
    if (count !== ids.length) return { error: 'One or more equipment links are invalid for this project' }
  }
  return { ids }
}

function denormalizeIssuePayload(body) {
  if (!body || typeof body !== 'object') return body
  if (body.priority !== undefined && body.severity === undefined) {
    body.severity = body.priority
  }
  delete body.priority
  if (body.responsible_person !== undefined && body.assignedTo === undefined) {
    body.assignedTo = body.responsible_person
  }
  delete body.responsible_person
  return body
}

const LIST_SORT_FIELDS = new Set([
  'updatedAt',
  'createdAt',
  'number',
  'tag',
  'title',
  'type',
  'priority',
  'status',
  'dateFound',
  'dueDate',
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

// multer memory storage for small images
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 250 * 1024 } });
// documents uploader (up to ~10MB per file)
const uploadDocs = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const uploadLimiter = rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'uploads' })

// Allowed document mime types (match activities routes)
const ALLOWED_DOC_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
  'text/plain',
  'text/csv',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/zip',
]);

function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function getBackendBaseUrl(req) {
  const envBase = process.env.BACKEND_URL;
  if (envBase) return envBase.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.get('host') || `localhost:${process.env.PORT || 4242}`;
  return `${proto}://${host}`;
}

// Light projection for list responses to avoid pulling large blobs.
// Includes __v so clients can send it back for optimistic-lock updates.
const LIGHT_FIELDS = 'number tag title type priority severity status projectId spaceId assignedTo responsible_person foundBy dateFound description system location assetId activityId systemId createdAt updatedAt dueDate closedBy closedDate labels recommendation resolution origin source oprItemIds equipmentIds lifeSafety lifeSafetyNote reference response verification __v';

// The list leaves comments and photos out; say how many there are. Photos are
// files in the folder Photos/Issue/<id>, which exists once one was added.
async function addCounts(projectId, items) {
  if (!items.length) return items
  const ids = items.map((i) => i._id)
  const [comments, folders] = await Promise.all([
    Issue.aggregate([
      { $match: { _id: { $in: ids } } },
      { $project: { n: { $size: { $ifNull: ['$comments', []] } } } },
    ]),
    DocFolder.find({ projectId, deletedAt: null, path: { $in: ids.map((id) => `Photos/Issue/${id}`) } }).select('name').lean(),
  ])
  const files = folders.length
    ? await DocFile.aggregate([
      { $match: { folderId: { $in: folders.map((f) => f._id) }, status: 'ready', contentType: /^image\// } },
      { $group: { _id: '$folderId', n: { $sum: 1 } } },
    ])
    : []
  const commentsOf = new Map(comments.map((c) => [String(c._id), c.n]))
  const filesIn = new Map(files.map((f) => [String(f._id), f.n]))
  const photosOf = new Map(folders.map((f) => [String(f.name), filesIn.get(String(f._id)) || 0]))
  return items.map((i) => ({
    ...i,
    commentsCount: commentsOf.get(String(i._id)) || 0,
    docsPhotosCount: photosOf.get(String(i._id)) || 0,
  }))
}

// runMiddleware extracted to ../middleware/runMiddleware.js

// Create a new issue (assign project-scoped atomic number)
// Creating an issue is a premium action and requires an active subscription for the project
router.post(
  '/',
  auth,
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requirePermission('issues.create', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('issues'),
  enforceLimit('issues', async (projectId) => Issue.countDocuments({ projectId })),
  async (req, res) => {
  try {
    const { projectId } = req.body || {};

    // Sanitize rich text fields (Quill HTML) to reduce XSS risk
    if (req.body && req.body.description) {
      req.body.description = sanitizeHtml(String(req.body.description), {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat(['h1', 'h2', 'h3', 'img']),
        allowedAttributes: {
          a: ['href', 'name', 'target'],
          img: ['src', 'alt'],
        },
      });
    }
    if (req.body && req.body.recommendation) {
      req.body.recommendation = sanitizeHtml(String(req.body.recommendation), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (req.body && req.body.resolution) {
      req.body.resolution = sanitizeHtml(String(req.body.resolution), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // Checklist-raised issues must carry a recommendation (Activity report
    // redesign: checklist-generated issues #15-17 shipped without one).
    if (String((req.body || {}).origin || '').toLowerCase() === 'checklist' && !String((req.body || {}).recommendation || '').trim()) {
      return res.status(400).send({ error: 'A recommendation is required for issues raised from a checklist' });
    }

    // Issue report redesign Step 2: sanitize the new fields, validate
    // equipment links, and default the life-safety flag ON for Critical.
    sanitizeIssueExtras(req.body)
    const eqCheck = await validateEquipmentIds(req.body, projectId)
    if (eqCheck.error) return res.status(400).send({ error: eqCheck.error })
    if (eqCheck.ids !== undefined) req.body.equipmentIds = eqCheck.ids
    const sevIn = String((req.body || {}).severity || (req.body || {}).priority || '').toLowerCase()
    if (sevIn === 'critical' && typeof (req.body || {}).lifeSafety === 'undefined') {
      req.body.lifeSafety = true
    }

    // Accept a client-supplied _id for offline creates (idempotent replay).
    // Checked BEFORE the counter increment so a replay doesn't burn a number.
    const cid = await applyClientId(Issue, req, projectId);
    if (cid.handled) return res.status(cid.status).send(cid.body);

    // Atomically increment a per-project counter (lastIssueNumber)
    // Use findByIdAndUpdate on the Project to $inc lastIssueNumber and get the new value
    const updatedProject = await Project.findByIdAndUpdate(
      projectId,
      { $inc: { lastIssueNumber: 1 } },
      { new: true, upsert: false }
    );

    if (!updatedProject) return res.status(404).send({ error: 'Project not found' });

    const assignedNumber = updatedProject.lastIssueNumber || 0;

    // Validate OPR item links (optional)
    const oprValidation = await validateOprItemIds({ projectId, oprItemIds: (req.body || {}).oprItemIds })
    if (oprValidation.error) return res.status(400).send({ error: oprValidation.error })

    // Compose the issue with the assigned number to ensure atomic assignment.
    // Translate UI field names (priority/responsible_person) to the schema-
    // canonical fields (severity/assignedTo) before construction so Mongoose
    // strict mode doesn't silently drop them.
    const issueData = denormalizeIssuePayload({ ...req.body, number: assignedNumber });
    if (oprValidation.ids !== undefined) issueData.oprItemIds = oprValidation.ids
    if (cid.id) issueData._id = cid.id
    const issue = new Issue(issueData);
    await issue.save();

    // Add issue to the corresponding project issues array
    updatedProject.issues.push(issue._id);
    await updatedProject.save();
    await logCreated('issues', issue, req.user)

    res.status(201).send(issue);
  } catch (error) {
    console.error('[issues] create error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to create issue' });
  }
});

// Read issues (paginated, filtered, light projection, optional facets)
router.get(
  '/',
  auth,
  requireFeature('issues'),
  requirePermission('issues.read', { projectParam: 'projectId' }),
  async (req, res) => {
  try {
	    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
	    const perPage = Math.min(200, Math.max(1, parseInt(req.query.perPage, 10) || 25))
	    let sortBy = normalizeSortBy(req.query.sortBy, LIST_SORT_FIELDS, 'updatedAt')
	    // Translate UI field names to schema-canonical ones for the actual sort.
	    if (sortBy === 'priority') sortBy = 'severity'
	    const sortDir = normalizeSortDir(req.query.sortDir)
	    const projectId = req.query.projectId
	    const includeFacets = String(req.query.includeFacets || '').toLowerCase() === 'true' || String(req.query.includeFacets || '') === '1'

    if (!projectId) {
      return res.status(200).send({ items: [], total: 0, totalAll: 0 })
    }
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) {
      return res.status(400).send({ error: 'Invalid projectId' })
    }

    const filter = { projectId }
    const and = []
    if (req.query.search) {
      const rx = buildSafeRegex(req.query.search, { maxLen: 128 })
      if (rx) filter.$or = [
        { tag: { $regex: rx } },
        { title: { $regex: rx } },
        { type: { $regex: rx } },
        { severity: { $regex: rx } },
        { status: { $regex: rx } },
      ]
    }
	    if (req.query.type !== undefined) {
	      const v = normalizeOptionalFilterString(req.query.type)
	      if (v === undefined) return res.status(400).send({ error: 'Invalid type' })
	      if (v) filter.type = v
	    }
	    if (req.query.priority !== undefined) {
	      const v = normalizeOptionalFilterString(req.query.priority)
	      if (v === undefined) return res.status(400).send({ error: 'Invalid priority' })
	      // priority is the UI name for the schema's `severity` field.
	      if (v) filter.severity = v
	    }
	    if (req.query.status !== undefined) {
	      const v = normalizeOptionalFilterString(req.query.status)
	      if (v === undefined) return res.status(400).send({ error: 'Invalid status' })
	      if (v) filter.status = v
	    }

    // Hide closed/canceled issues
    if (normalizeBoolFlag(req.query.hideClosed)) {
      and.push({ status: { $nin: ['Closed', 'closed', 'Canceled', 'Cancelled', 'canceled', 'cancelled'] } })
    }

    // My Issues (responsible == current user)
    if (normalizeBoolFlag(req.query.mine)) {
      const u = req.user || {}
      const email = String(u.email || '').trim()
      const name = String([u.firstName, u.lastName].filter(Boolean).join(' ')).trim()
      const rxs = []
      if (email) {
        const base = buildSafeRegex(email, { maxLen: 128, flags: 'i' })
        if (base) rxs.push(new RegExp(`^${base.source}$`, 'i'))
      }
      if (name) {
        const base = buildSafeRegex(name, { maxLen: 128, flags: 'i' })
        if (base) rxs.push(new RegExp(`^${base.source}$`, 'i'))
      }
      if (!rxs.length) {
        and.push({ _id: { $in: [] } })
      } else {
        and.push({
          $or: rxs.flatMap((rx) => ([
            { assignedTo: { $regex: rx } },
            { responsible_person: { $regex: rx } },
          ])),
        })
      }
    }

    // Text filters (substring)
    if (req.query.location !== undefined) {
      const v = normalizeOptionalFilterString(req.query.location, { maxLen: 128, allowAll: false })
      if (v === undefined) return res.status(400).send({ error: 'Invalid location' })
      if (v) {
        const rx = buildSafeRegex(v, { maxLen: 128 })
        if (rx) and.push({ location: { $regex: rx } })
      }
    }
    if (req.query.system !== undefined) {
      const v = normalizeOptionalFilterString(req.query.system, { maxLen: 128, allowAll: false })
      if (v === undefined) return res.status(400).send({ error: 'Invalid system' })
      if (v) {
        const rx = buildSafeRegex(v, { maxLen: 128 })
        if (rx) and.push({ system: { $regex: rx } })
      }
    }
    if (req.query.responsible !== undefined) {
      const v = normalizeOptionalFilterString(req.query.responsible, { maxLen: 128, allowAll: false })
      if (v === undefined) return res.status(400).send({ error: 'Invalid responsible' })
      if (v) {
        const rx = buildSafeRegex(v, { maxLen: 128 })
        if (rx) {
          and.push({
            $or: [
              { assignedTo: { $regex: rx } },
              { responsible_person: { $regex: rx } },
            ],
          })
        }
      }
    }

    // Date range filters (YYYY-MM-DD)
    if (req.query.dateFoundFrom !== undefined || req.query.dateFoundTo !== undefined) {
      const from = normalizeIsoDateOnly(req.query.dateFoundFrom)
      const to = normalizeIsoDateOnly(req.query.dateFoundTo)
      if (from === undefined || to === undefined) return res.status(400).send({ error: 'Invalid dateFound range' })
      const cond = {}
      if (from) cond.$gte = from
      if (to) cond.$lte = to
      if (Object.keys(cond).length) and.push({ dateFound: cond })
    }
    if (req.query.dueDateFrom !== undefined || req.query.dueDateTo !== undefined) {
      const from = normalizeIsoDateOnly(req.query.dueDateFrom)
      const to = normalizeIsoDateOnly(req.query.dueDateTo)
      if (from === undefined || to === undefined) return res.status(400).send({ error: 'Invalid dueDate range' })
      const cond = {}
      if (from) cond.$gte = from
      if (to) cond.$lte = to
      if (Object.keys(cond).length) and.push({ dueDate: cond })
    }

    // Tags filter (labels[] match any; case-insensitive exact)
    if (req.query.tags !== undefined) {
      const raw = String(req.query.tags || '').trim()
      if (raw.length > 512) return res.status(400).send({ error: 'Invalid tags' })
      const parts = raw
        ? raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 30)
        : []
      const rxs = []
      for (const t of parts) {
        const base = buildSafeRegex(t, { maxLen: 64, flags: 'i' })
        if (base) rxs.push(new RegExp(`^${base.source}$`, 'i'))
      }
      if (rxs.length) and.push({ labels: { $in: rxs } })
    }

    // OPR filters
    if (normalizeBoolFlag(req.query.hasOpr)) {
      and.push({ oprItemIds: { $exists: true, $ne: [] } })
    }
    if (req.query.oprItemId !== undefined) {
      const s = normalizeOptionalFilterString(req.query.oprItemId, { maxLen: 64, allowAll: true })
      if (s === undefined) return res.status(400).send({ error: 'Invalid oprItemId' })
      if (s) {
        if (!mongoose.Types.ObjectId.isValid(String(s))) return res.status(400).send({ error: 'Invalid oprItemId' })
        and.push({ oprItemIds: String(s) })
      }
    }
    if (req.query.oprCategoryId !== undefined) {
      const s = normalizeOptionalFilterString(req.query.oprCategoryId, { maxLen: 64, allowAll: true })
      if (s === undefined) return res.status(400).send({ error: 'Invalid oprCategoryId' })
      if (s) {
        if (!mongoose.Types.ObjectId.isValid(String(s))) return res.status(400).send({ error: 'Invalid oprCategoryId' })
        const orgId = String(projectId)
        const rows = await OprItem.find({ orgId, projectId, categoryId: String(s) }).select('_id').lean()
        const ids = Array.isArray(rows) ? rows.map((r) => String(r._id)).filter(Boolean) : []
        // If no items exist in this category, no issues can match.
        if (ids.length === 0) and.push({ _id: { $in: [] } })
        else and.push({ oprItemIds: { $in: ids } })
      }
    }

    if (and.length) filter.$and = and

    const totalAll = await Issue.countDocuments({ projectId })
    const total = await Issue.countDocuments(filter)
    const items = await Issue.find(filter)
      .select(LIGHT_FIELDS)
      .sort({ [sortBy]: sortDir })
      .skip((page - 1) * perPage)
      .limit(perPage)
      .lean()

    let facets = {}
    if (includeFacets) {
      let projectObjectId = null
      try { projectObjectId = new mongoose.Types.ObjectId(projectId) } catch {}
      const projectMatch = projectObjectId ? { projectId: projectObjectId } : { projectId }
      const aggTypes = await Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: '$type', count: { $sum: 1 } } },
      ])
      const aggPriorities = await Issue.aggregate([
        { $match: projectMatch },
        { $project: { priority: { $ifNull: ['$priority', '$severity'] } } },
        { $group: { _id: '$priority', count: { $sum: 1 } } },
      ])
      const aggStatuses = await Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      facets = {
        types: aggTypes.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
        priorities: aggPriorities.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
        statuses: aggStatuses.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
      }
    }

    res.status(200).send({ items: await addCounts(projectId, items), total, totalAll, ...facets })
  } catch (error) {
    console.error('[issues] list error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to list issues' });
  }
});

// Project-wide issue analytics for charts
router.get('/analytics', auth, requireFeature('issues'), requirePermission('issues.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const projectId = req.query.projectId
    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })
    const projectObjectId = new mongoose.Types.ObjectId(String(projectId))
    const projectMatch = { projectId: projectObjectId }

    const [
      issuesByStatusAgg,
      issuesByTypeAgg,
      issuesByPriorityAgg,
      issuesBySystemAgg,
      issuesByLocationAgg,
      issuesByEquipmentAgg,
    ] = await Promise.all([
      Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$status', 'Unspecified'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$type', 'Unspecified'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Issue.aggregate([
        { $match: projectMatch },
        { $project: { priority: { $ifNull: ['$priority', '$severity'] } } },
        { $group: { _id: { $ifNull: ['$priority', 'Unspecified'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$system', 'Unspecified'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Issue.aggregate([
        { $match: projectMatch },
        { $group: { _id: { $ifNull: ['$location', 'Unspecified'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Issue.aggregate([
        { $match: projectMatch },
        { $match: { assetId: { $ne: null } } },
        { $group: { _id: '$assetId', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 50 },
      ]),
    ])

    const issuesByStatus = Array.isArray(issuesByStatusAgg)
      ? issuesByStatusAgg.map((x) => ({ name: String(x._id || 'Unspecified'), count: Number(x.count || 0) }))
      : []
    const issuesByType = Array.isArray(issuesByTypeAgg)
      ? issuesByTypeAgg.map((x) => ({ name: String(x._id || 'Unspecified'), count: Number(x.count || 0) }))
      : []
    const issuesByPriority = Array.isArray(issuesByPriorityAgg)
      ? issuesByPriorityAgg.map((x) => ({ name: String(x._id || 'Unspecified'), count: Number(x.count || 0) }))
      : []
    const issuesBySystem = Array.isArray(issuesBySystemAgg)
      ? issuesBySystemAgg.map((x) => ({ name: String(x._id || 'Unspecified'), count: Number(x.count || 0) }))
      : []
    const issuesByLocation = Array.isArray(issuesByLocationAgg)
      ? issuesByLocationAgg.map((x) => ({ name: String(x._id || 'Unspecified'), count: Number(x.count || 0) }))
      : []

    const equipmentIds = Array.isArray(issuesByEquipmentAgg) ? issuesByEquipmentAgg.map((x) => x && x._id).filter(Boolean) : []
    let equipmentMap = new Map()
    if (equipmentIds.length) {
      const equip = await Equipment.find({ _id: { $in: equipmentIds } }).select('_id tag title').lean()
      equipmentMap = new Map(equip.map((e) => [String(e._id), e]))
    }
    const issuesByEquipment = Array.isArray(issuesByEquipmentAgg)
      ? issuesByEquipmentAgg.map((x) => {
        const eid = String(x._id || '')
        const e = equipmentMap.get(eid)
        const label = String(e?.tag || e?.title || 'Unknown')
        return { equipmentId: eid, name: label, count: Number(x.count || 0) }
      })
      : []

    return res.status(200).send({
      issuesByStatus,
      issuesByType,
      issuesByPriority,
      issuesBySystem,
      issuesByLocation,
      issuesByEquipment,
    })
  } catch (error) {
    console.error('[issues] analytics error', error && (error.stack || error.message || error))
    return sendServerError(res, error, 'Failed to load analytics')
  }
})

async function loadIssueProjectId(req, res, next) {
  try {
    const issueId = String(req.params.id || '').trim()
    if (!issueId) return res.status(400).send({ error: 'Issue id is required' })
    if (!mongoose.Types.ObjectId.isValid(issueId)) return res.status(400).send({ error: 'Invalid issue id' })
    const issue = await Issue.findById(issueId).select('projectId').lean()
    if (!issue) return res.status(404).send({ error: 'Issue not found' })
    req.query = { ...(req.query || {}), projectId: String(issue.projectId) }
    req.body = req.body || {}
    req.body.projectId = issue.projectId
    return next()
  } catch (e) {
    return sendServerError(res, e, 'Failed to resolve issue project')
  }
}

// Read a single issue by ID
router.get('/:id', auth, requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), requirePermission('issues.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const issue = await Issue.findById(req.params.id).lean();
    if (!issue) {
      return res.status(404).send();
    }

    // Include doc-backed counts for Azure Photos/Attachments tabs.
    // These folders are created lazily by the UI, so missing folder => count 0.
    const projectId = String(req.query.projectId || issue.projectId || '')
    const issueId = String(req.params.id || '')
    const photosPath = `Photos/Issue/${issueId}`
    const attachmentsPath = `Attachments/Issue/${issueId}`

    const [photosFolder, attachmentsFolder] = await Promise.all([
      DocFolder.findOne({ projectId, deletedAt: null, path: photosPath }).select('_id').lean(),
      DocFolder.findOne({ projectId, deletedAt: null, path: attachmentsPath }).select('_id').lean(),
    ])

    const [docsPhotosCount, docsAttachmentsCount] = await Promise.all([
      photosFolder
        ? DocFile.countDocuments({ projectId, folderId: photosFolder._id, status: 'ready', contentType: /^image\// })
        : 0,
      attachmentsFolder
        ? DocFile.countDocuments({ projectId, folderId: attachmentsFolder._id, status: { $ne: 'deleted' } })
        : 0,
    ])

    res.status(200).send({
      ...issue,
      docsPhotosCount: Number(docsPhotosCount || 0),
      docsAttachmentsCount: Number(docsAttachmentsCount || 0),
    });
  } catch (error) {
    console.error('[issues] get error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load issue' });
  }
});

// Issue logs: read by issue id
router.get('/:id/logs', auth, requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), requirePermission('issues.read', { projectParam: 'projectId' }), readLogs('issues'))

// Upload photos for an issue (multipart/form-data)
router.post('/:id/photos', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), uploadLimiter, upload.array('photos', 16), async (req, res) => {
  try {
    const issue = await Issue.findById(req.params.id)
    if (!issue) return res.status(404).send({ error: 'Issue not found' })

    // ensure middleware can validate project subscription
    req.body = req.body || {}
    req.body.projectId = issue.projectId

    // Check project-scoped permission then subscription
    await runMiddleware(req, res, requirePermission('issues.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const existingCount = Array.isArray(issue.photos) ? issue.photos.length : 0;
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
      const uploadedByName = [uploader.firstName, uploader.lastName].filter(Boolean).join(' ') || uploader.email || '';
      const uploadedByAvatar = uploader.avatar || (uploader.contact && uploader.contact.avatar) || '';
      issue.photos.push({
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

    await issue.save();
    return res.status(200).send(issue);
  } catch (error) {
    console.error('[issues] upload photos error', error && (error.stack || error.message || error))
    return res.status(500).send({ error: 'Upload failed' })
  }
})

// Update an issue by ID
// Updating an issue requires an active subscription. Load the issue first, set projectId so middleware can validate,
// then perform the update if allowed.
router.patch('/:id', auth, requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), async (req, res) => {
  try {
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).send();

    // ensure middleware can see the parent project ID
    req.body = req.body || {}
    req.body.projectId = issue.projectId

    // Sanitize rich text fields (Quill HTML) to reduce XSS risk
    if (typeof req.body.description === 'string') {
      req.body.description = sanitizeHtml(String(req.body.description), {
        allowedTags: sanitizeHtml.defaults.allowedTags.concat(['h1', 'h2', 'h3', 'img']),
        allowedAttributes: {
          a: ['href', 'name', 'target'],
          img: ['src', 'alt'],
        },
      });
    }
    if (typeof req.body.recommendation === 'string') {
      req.body.recommendation = sanitizeHtml(String(req.body.recommendation), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof req.body.resolution === 'string') {
      req.body.resolution = sanitizeHtml(String(req.body.resolution), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // require project update permission (anyone on the team may comment) then subscription
    const project = await Project.findById(issue.projectId).select('team users').lean()
    const { canEdit, canSave } = await saveAccess(req.user, project, 'issues', req.body)
    if (!canSave) return res.status(403).send({ error: 'Forbidden' })
    await runMiddleware(req, res, requireActiveProject);

    try {
      // If status is transitioning, set/clear closed metadata
      const incoming = req.body || {};
      const prevStatus = String(issue.status || '').toLowerCase();
      const nextStatus = typeof incoming.status === 'string' ? String(incoming.status).toLowerCase() : prevStatus;

      // Helper to format ISO date (YYYY-MM-DD)
      function isoDate(d) {
        try {
          const dt = d instanceof Date ? d : new Date(d);
          const y = dt.getFullYear();
          const m = String(dt.getMonth() + 1).padStart(2, '0');
          const day = String(dt.getDate()).padStart(2, '0');
          return `${y}-${m}-${day}`;
        } catch (_) { return undefined }
      }

      // --- Issue report redesign Step 2 --------------------------------
      sanitizeIssueExtras(incoming)
      const eqCheck = await validateEquipmentIds(incoming, issue.projectId)
      if (eqCheck.error) return res.status(400).send({ error: eqCheck.error })
      if (eqCheck.ids !== undefined) incoming.equipmentIds = eqCheck.ids

      // A closing verification outcome closes the issue and stamps the
      // closed metadata automatically.
      const incomingOutcome = incoming.verification && typeof incoming.verification === 'object'
        ? String(incoming.verification.outcome || '')
        : ''
      if (incomingOutcome && CLOSING_OUTCOMES.has(incomingOutcome)) {
        if (typeof incoming.status !== 'string') incoming.status = 'Closed'
        if (!incoming.closedDate) incoming.closedDate = String(incoming.verification.verifiedDate || '') || isoDate(new Date())
        if (!incoming.closedBy) {
          const u = req.user || {}
          incoming.closedBy = String(incoming.verification.verifiedBy || '') || [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email || 'System'
        }
      }

      // Closing requires a verification outcome (incoming or already recorded).
      const effectiveNext = typeof incoming.status === 'string' ? String(incoming.status).toLowerCase() : prevStatus
      if (effectiveNext === 'closed' && prevStatus !== 'closed') {
        const effOutcome = incomingOutcome || String((issue.verification && issue.verification.outcome) || '')
        if (!CLOSING_OUTCOMES.has(effOutcome)) {
          return res.status(400).send({ error: 'A verification outcome is required to close an issue (verify it, or record Accepted by Owner as-is)' })
        }
      }

      const isClosing = effectiveNext === 'closed' && prevStatus !== 'closed';
      const isReopening = effectiveNext !== 'closed' && prevStatus === 'closed';

      if (isClosing) {
        // If client didn't provide, stamp closedDate/closedBy
        if (!incoming.closedDate) incoming.closedDate = isoDate(new Date());
        if (!incoming.closedBy) {
          const u = req.user || {};
          const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
          incoming.closedBy = name || u.email || 'System';
        }
      }
      if (isReopening) {
        incoming.closedDate = '';
        incoming.closedBy = '';
      }

      // Validate OPR item links (optional)
      const oprValidation = await validateOprItemIds({ projectId: issue.projectId, oprItemIds: incoming.oprItemIds })
      if (oprValidation.error) return res.status(400).send({ error: oprValidation.error })
      if (oprValidation.ids !== undefined) incoming.oprItemIds = oprValidation.ids

      // Translate UI field names (priority/responsible_person) to schema-
      // canonical fields (severity/assignedTo) before update.
      denormalizeIssuePayload(incoming);

      // Optimistic-concurrency: when the client sends `__v` (or If-Match),
      // 409 on mismatch so two-tab edits don't silently overwrite each
      // other. No-op when the client doesn't send it (back-compat).
      const expectedVersion = readExpectedVersion(req);

      if (incoming.comments !== undefined) {
        const plan = planComments(issue.comments, incoming.comments, req.user, { canRemoveAny: canEdit })
        if (commentsOnly(incoming) && plan.added.length && !plan.altered) {
          const commented = await addComments(Issue, issue._id, plan.added)
          await logUpdated('issues', issue, commented, req.user)
          return res.status(200).send(commented)
        }
        // Judge other changes against the version the client saw.
        if (expectedVersion !== null && expectedVersion !== issue.__v) return sendConflict(res, issue)
        if (plan.added.length || plan.altered) incoming.comments = plan.comments
        else delete incoming.comments
      }

      const result = await applyOptimisticUpdate(
        Issue, req.params.id, incoming, expectedVersion,
        { new: true, runValidators: true }
      );
      if (result.notFound) return res.status(404).send();
      if (result.conflict) return sendConflict(res, result.current);
      await logUpdated('issues', issue, result.updated, req.user)
      return res.status(200).send(result.updated);
    } catch (err) {
      if (err && err.status) return res.status(err.status).send({ error: err.message })
      console.error('[issues] update inner error', err && (err.stack || err.message || err))
      return res.status(400).send({ error: err && err.message ? String(err.message) : 'Failed to update issue' });
    }
  } catch (error) {
    console.error('[issues] update error', error && (error.stack || error.message || error))
    return res.status(500).send({ error: 'Failed to update issue' });
  }
});

// Delete an issue by ID
// Deleting an issue requires an active subscription for the parent project. Load the issue, set projectId for middleware,
// then delete if allowed.
router.delete('/:id', auth, requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), async (req, res) => {
  try {
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).send();

    req.body = req.body || {}
    req.body.projectId = issue.projectId

    await runMiddleware(req, res, requirePermission('issues.delete', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    try {
      await Issue.findByIdAndDelete(req.params.id);
      // Remove issue from the corresponding project
      const project = await Project.findById(issue.projectId);
      if (project) {
        project.issues.pull(issue._id);
        await project.save();
      }
      await logDeleted('issues', issue, req.user)
      return res.status(200).send(issue);
    } catch (err) {
      console.error('[issues] delete inner error', err && (err.stack || err.message || err))
      return res.status(500).send({ error: 'Failed to delete issue' });
    }
  } catch (error) {
    console.error('[issues] delete error', error && (error.stack || error.message || error))
    return res.status(500).send({ error: 'Failed to delete issue' });
  }
});

// POST /api/issues/:id/logs -> append one log event
router.post('/:id/logs', auth, requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), async (req, res) => {
  try {
    await runMiddleware(req, res, requirePermission('issues.update', { projectParam: 'projectId' }))
    await runMiddleware(req, res, requireActiveProject)
    const id = req.params.id
    const event = normalizeLogEvent(req.body, { user: personName(req.user) })
    if (!event) return res.status(400).send({ error: 'type is required' })
    if (isServerEntry(event)) return res.status(201).send({ ok: true })
    // Cap total size to last 5000 entries
    const updated = await Issue.findByIdAndUpdate(
      id,
      { $push: { logs: { $each: [event], $slice: -5000 } }, $set: { updatedAt: new Date() } },
      { new: true, projection: { _id: 1 } }
    )
    if (!updated) return res.status(404).send({ error: 'Issue not found' })
    return res.status(201).send({ ok: true })
  } catch (err) {
    console.error('append issue log error', err)
    return res.status(500).send({ error: 'Failed to append log' })
  }
})

// Remove a single photo by index for an issue
router.delete('/:id/photos/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), loadIssueProjectId, requireFeature('issues'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10)
    const issue = await Issue.findById(req.params.id)
    if (!issue) return res.status(404).send({ error: 'Issue not found' })

    // attach projectId for subscription check
    req.body = req.body || {}
    req.body.projectId = issue.projectId

    await runMiddleware(req, res, requirePermission('issues.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const arr = Array.isArray(issue.photos) ? issue.photos : []
    if (idx >= arr.length) return res.status(400).send({ error: 'Photo index out of range' })
    arr.splice(idx, 1)
    issue.photos = arr
    await issue.save()
    return res.status(200).send(issue)
  } catch (error) {
    console.error('[issues] remove photo error', error)
    return res.status(500).send({ error: 'Failed to remove photo' })
  }
})

// Upload attachments (documents) for an issue
router.post('/:id/attachments', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), loadIssueProjectId, requireFeature('issues'), uploadLimiter, uploadDocs.array('attachments', 16), async (req, res) => {
  try {
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).send({ error: 'Issue not found' });

    // ensure subscription guard by injecting projectId
    req.body = req.body || {};
    req.body.projectId = issue.projectId;

    await runMiddleware(req, res, requirePermission('issues.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const incoming = Array.isArray(req.files) ? req.files : [];
    if (incoming.length === 0) return res.status(400).send({ error: 'No files uploaded' });

      let useS3 = !!process.env.S3_BUCKET;
      const urls = [];
      if (useS3) {
        let S3Client, PutObjectCommand;
        try {
          ({ S3Client, PutObjectCommand } = require('@aws-sdk/client-s3'));
        } catch (e) {
          console.warn('[issues] S3 requested but @aws-sdk/client-s3 not installed; falling back to local storage');
          useS3 = false;
        }
        if (useS3) {
          const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
          for (const f of incoming) {
            if (!ALLOWED_DOC_MIME.has(f.mimetype)) {
              return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
            }
            const key = `issues/${issue._id}/${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
            await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, Body: f.buffer, ContentType: f.mimetype }));
            const base = process.env.S3_PUBLIC_BASE || `https://${process.env.S3_BUCKET}.s3.amazonaws.com`;
            urls.push({ filename: f.originalname, url: `${base}/${key}`, type: f.mimetype });
          }
        }
      }
      if (!useS3) {
        // Local file storage to /uploads/issues/:id
        const dir = path.join(__dirname, '..', 'uploads', 'issues', String(issue._id));
        ensureDir(dir);
        for (const f of incoming) {
          if (!ALLOWED_DOC_MIME.has(f.mimetype)) {
            return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
          }
          const safeName = `${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const fullPath = path.join(dir, safeName);
          fs.writeFileSync(fullPath, f.buffer);
          const base = getBackendBaseUrl(req);
          const url = `${base}/uploads/issues/${issue._id}/${safeName}`;
          urls.push({ filename: f.originalname, url, type: f.mimetype });
        }
      }

      for (const u of urls) {
        issue.attachments.push({ filename: u.filename, url: u.url, type: u.type, uploadedBy: req.user ? req.user._id : undefined, createdAt: new Date() });
      }
      await issue.save();
      return res.status(200).send(issue);
  } catch (error) {
    console.error('[issues] attachments upload error', error && (error.stack || error.message || error));
    return res.status(500).send({ error: 'Upload failed' });
  }
});

// Remove an attachment by index; best-effort delete local file if under uploads
router.delete('/:id/attachments/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), loadIssueProjectId, requireFeature('issues'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10);
    const issue = await Issue.findById(req.params.id);
    if (!issue) return res.status(404).send({ error: 'Issue not found' });

    // attach projectId for subscription check
    req.body = req.body || {};
    req.body.projectId = issue.projectId;

    await runMiddleware(req, res, requirePermission('issues.update', { projectParam: 'projectId' }));
    await runMiddleware(req, res, requireActiveProject);

    const arr = Array.isArray(issue.attachments) ? issue.attachments : [];
    if (idx >= arr.length) return res.status(400).send({ error: 'Attachment index out of range' });
    const [removed] = arr.splice(idx, 1);
    issue.attachments = arr;
    await issue.save();

    tryDeleteLocalUpload({ url: removed && removed.url, prefix: `issues/${req.params.id}` })

    return res.status(200).send(issue);
  } catch (error) {
    console.error('[issues] remove attachment error', error);
    return res.status(500).send({ error: 'Failed to remove attachment' });
  }
});

module.exports = router;
