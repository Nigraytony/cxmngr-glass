const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Template = require('../models/template');
const Equipment = require('../models/equipment');
const Project = require('../models/project');
const DocFolder = require('../models/docFolder')
const DocFile = require('../models/docFile')
const { auth } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { requireActiveProject } = require('../middleware/subscription');
const { requireFeature } = require('../middleware/planGuard');
const { requireNotDisabled } = require('../middleware/killSwitch');
const { isObjectId, requireBodyField, requireObjectIdBody, requireObjectIdParam, requireIntParam } = require('../middleware/validate');
const { tryDeleteLocalUpload } = require('../utils/uploads')
const { cascadeTemplate } = require('../utils/cascadeDelete');
const { listPresets, getPreset, buildTemplateDoc } = require('../utils/templatePresets');
const { buildInstanceUpdate } = require('../utils/templatePush');
const { logCreated, logUpdated, logDeleted, logMany, readLogs } = require('../utils/recordLog')
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { rateLimit } = require('../middleware/rateLimit');
const sanitizeHtml = require('sanitize-html');
const { buildSafeRegex } = require('../utils/search')
const XLSX = require('xlsx')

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

const LIST_SORT_FIELDS = new Set([
  'updatedAt',
  'createdAt',
  'tag',
  'title',
  'type',
  'system',
  'status',
])

// Mirror equipment routes for templates
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 250 * 1024 } });
const uploadDocs = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const uploadLimiter = rateLimit({ windowMs: 60_000, max: 60, keyPrefix: 'uploads' })

function validatePhotosArray(photos) {
  if (!Array.isArray(photos)) return true;
  if (photos.length > 16) return false;
  for (const p of photos) {
    if (!p.data || !p.size) return false;
    if (p.size > 250 * 1024) return false; // 250 KB
  }
  return true;
}

function pickTemplatePayload(source) {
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
    'checklists',
    'functionalTests',
    'components',
    'images',
    'history',
    'labels',
    'tags',
    'metadata',
    'projectId',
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

function toPlainTemplate(doc) {
  if (!doc) return doc
  const t = (typeof doc.toObject === 'function') ? doc.toObject() : JSON.parse(JSON.stringify(doc))
  // Backward compatibility: parse stringified JSON fields
  if (typeof t.checklists === 'string') {
    try { t.checklists = JSON.parse(t.checklists) } catch { t.checklists = [] }
  }
  if (!Array.isArray(t.checklists)) t.checklists = []
  if (typeof t.functionalTests === 'string') {
    try { t.functionalTests = JSON.parse(t.functionalTests) } catch { t.functionalTests = [] }
  }
  if (!Array.isArray(t.functionalTests)) t.functionalTests = []
  return t
}

// Light projection for list responses (avoid heavy fields)
const LIGHT_FIELDS = 'number tag title type system status projectId responsible template orderDate installationDate balanceDate testDate labels tags metadata createdAt updatedAt'

// Create
router.post(
  '/',
  auth,
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requirePermission('templates.create', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('templates'),
  async (req, res) => {
  try {
    const payload = pickTemplatePayload(req.body)
    if (typeof payload.description === 'string') {
      payload.description = sanitizeHtml(String(payload.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof payload.labels === 'string') {
      payload.labels = sanitizeHtml(String(payload.labels), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof payload.metadata === 'string') {
      payload.metadata = sanitizeHtml(String(payload.metadata), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    // Disallow clients from setting heavy media arrays on create; use upload endpoints.
    delete payload.photos
    delete payload.attachments
    delete payload.issues

    const rec = new Template(payload);
    await rec.save();
    await logCreated('templates', rec, req.user)
    res.status(201).send(rec);
  } catch (error) {
    console.error('[templates] create error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to create template' });
  }
});

// ── Preset library ──────────────────────────────────────────────────────────
// Defined before the `/:id` routes so `/presets` isn't captured as an id.

// List available preset templates (metadata only).
router.get('/presets', auth, (req, res) => {
  res.send({ items: listPresets() })
})

// Create one or more project templates from the preset library.
// Body: { projectId, keys?: string[] }  (keys omitted/empty => all presets).
// Skips any preset whose tag already exists in the project (idempotent).
router.post(
  '/presets/apply',
  auth,
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requirePermission('templates.create', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('templates'),
  async (req, res) => {
    try {
      const projectId = req.body.projectId
      const reqKeys = Array.isArray(req.body.keys) ? req.body.keys.map((k) => String(k || '').trim()).filter(Boolean) : []
      const allKeys = listPresets().map((p) => p.key)
      const keys = reqKeys.length ? reqKeys.filter((k) => allKeys.includes(k)) : allKeys
      if (!keys.length) return res.status(400).send({ error: 'No valid preset keys' })

      // Skip presets whose tag already exists in this project.
      const wantTags = keys.map((k) => { const p = getPreset(k); return p && p.tag }).filter(Boolean)
      const existing = await Template.find({ projectId, tag: { $in: wantTags } }).select('tag').lean()
      const existingTags = new Set(existing.map((t) => String(t.tag)))

      const created = []
      const skipped = []
      for (const key of keys) {
        const preset = getPreset(key)
        if (!preset) continue
        if (existingTags.has(preset.tag)) { skipped.push({ key, tag: preset.tag, reason: 'exists' }); continue }
        const rec = await Template.create(buildTemplateDoc(projectId, key))
        await logCreated('templates', rec, req.user)
        created.push({ id: String(rec._id), key, tag: rec.tag, title: rec.title })
      }
      return res.status(201).send({ created, skipped, createdCount: created.length, skippedCount: skipped.length })
    } catch (error) {
      console.error('[templates] presets apply error', error && (error.stack || error.message || error))
      return res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to apply presets' })
    }
  }
)

// Read all (paginated, filtered, light projection, optional facets)
router.get('/', auth, requireFeature('templates'), requirePermission('templates.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const perPage = Math.min(200, Math.max(1, parseInt(req.query.perPage, 10) || 25))
    const sortBy = normalizeSortBy(req.query.sortBy, LIST_SORT_FIELDS, 'updatedAt')
    const sortDir = normalizeSortDir(req.query.sortDir)
    const projectId = req.query.projectId
    const includeFacets = String(req.query.includeFacets || '').toLowerCase() === 'true' || String(req.query.includeFacets || '') === '1'

    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })

    const filter = { projectId }
    if (req.query.search) {
      const rx = buildSafeRegex(req.query.search, { maxLen: 128 })
      if (rx) filter.$or = [
        { tag: { $regex: rx } },
        { title: { $regex: rx } },
        { type: { $regex: rx } },
        { system: { $regex: rx } },
      ]
    }
    if (req.query.type !== undefined) {
      const v = normalizeOptionalFilterString(req.query.type)
      if (v === undefined) return res.status(400).send({ error: 'Invalid type' })
      if (v) filter.type = v
    }
    if (req.query.system !== undefined) {
      const v = normalizeOptionalFilterString(req.query.system)
      if (v === undefined) return res.status(400).send({ error: 'Invalid system' })
      if (v) filter.system = v
    }
    if (req.query.status !== undefined) {
      const v = normalizeOptionalFilterString(req.query.status)
      if (v === undefined) return res.status(400).send({ error: 'Invalid status' })
      if (v) filter.status = v
    }

    const totalAll = await Template.countDocuments({ projectId })
    const total = await Template.countDocuments(filter)
    // Reports ask for the description, which list pages don't need.
    const includeDetails = String(req.query.includeDetails || '') === '1'
    let items = await Template.find(filter)
      .select(includeDetails ? `${LIGHT_FIELDS} description` : LIGHT_FIELDS)
      .sort({ [sortBy]: sortDir })
      .skip((page - 1) * perPage)
      .limit(perPage)
      .lean()

    // Instances count: number of equipment records referencing each template.
    // We compute this for the current page only to keep list requests fast.
    const templateIds = items.map(t => t && t._id).filter(Boolean)
    if (templateIds.length) {
      let projectObjectId = null
      try { projectObjectId = new mongoose.Types.ObjectId(projectId) } catch {}
      const projectMatch = projectObjectId ? { projectId: projectObjectId } : { projectId }
      const instancesAgg = await Equipment.aggregate([
        { $match: { ...projectMatch, template: { $in: templateIds } } },
        { $group: { _id: '$template', count: { $sum: 1 } } },
      ])
      const instancesById = new Map(instancesAgg.map(a => [String(a && a._id), a && a.count ? a.count : 0]))
      items = items.map(t => ({
        ...t,
        instancesCount: instancesById.get(String(t && t._id)) || 0,
      }))

      // Component/Checklist/FPT counts — use $size at DB level to avoid fetching full arrays
      const countAgg = await Template.aggregate([
        { $match: { _id: { $in: templateIds } } },
        { $project: {
          componentsCount: { $size: { $ifNull: ['$components', []] } },
          checklistsCount: { $size: { $ifNull: ['$checklists', []] } },
          functionalTestsCount: { $size: { $ifNull: ['$functionalTests', []] } },
        } },
      ])
      const countById = new Map(countAgg.map(a => [String(a._id), a]))
      items = items.map(t => ({
        ...t,
        componentsCount: countById.get(String(t._id))?.componentsCount || 0,
        checklistsCount: countById.get(String(t._id))?.checklistsCount || 0,
        functionalTestsCount: countById.get(String(t._id))?.functionalTestsCount || 0,
      }))
    }

    let facets = {}
    if (includeFacets) {
      let projectObjectId = null
      try { projectObjectId = new mongoose.Types.ObjectId(projectId) } catch {}
      const projectMatch = projectObjectId ? { projectId: projectObjectId } : { projectId }
      const aggTypes = await Template.aggregate([
        { $match: projectMatch },
        { $group: { _id: '$type', count: { $sum: 1 } } },
      ])
      const aggStatuses = await Template.aggregate([
        { $match: projectMatch },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ])
      const aggSystems = await Template.aggregate([
        { $match: projectMatch },
        { $group: { _id: '$system', count: { $sum: 1 } } },
      ])
      facets = {
        types: aggTypes.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
        statuses: aggStatuses.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
        systems: aggSystems.map(a => ({ name: a?._id || 'Unknown', count: a?.count || 0 })).filter(f => f.name),
      }
    }

    res.status(200).send({ items, total, totalAll, ...facets })
  } catch (error) {
    console.error('[templates] list error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to list templates' });
  }
});

// Export templates as XLSX (all records matching filters for a project)
router.get('/export', auth, requireFeature('templates'), requirePermission('templates.read', { projectParam: 'projectId' }), async (req, res) => {
  try {
    const projectId = req.query.projectId
    if (!projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(projectId))) return res.status(400).send({ error: 'Invalid projectId' })

    const format = String(req.query.format || 'xlsx').toLowerCase()
    if (format && format !== 'xlsx') return res.status(400).send({ error: 'Only XLSX export is supported' })

    const filter = { projectId }
    if (req.query.search) {
      const rx = buildSafeRegex(req.query.search, { maxLen: 128 })
      if (rx) filter.$or = [
        { tag: { $regex: rx } },
        { title: { $regex: rx } },
        { type: { $regex: rx } },
        { system: { $regex: rx } },
      ]
    }
    if (req.query.type !== undefined) {
      const v = normalizeOptionalFilterString(req.query.type)
      if (v === undefined) return res.status(400).send({ error: 'Invalid type' })
      if (v) filter.type = v
    }
    if (req.query.system !== undefined) {
      const v = normalizeOptionalFilterString(req.query.system)
      if (v === undefined) return res.status(400).send({ error: 'Invalid system' })
      if (v) filter.system = v
    }
    if (req.query.status !== undefined) {
      const v = normalizeOptionalFilterString(req.query.status)
      if (v === undefined) return res.status(400).send({ error: 'Invalid status' })
      if (v) filter.status = v
    }

    const items = await Template.find(filter).sort({ tag: 1 }).lean()
    const records = items.map(toPlainTemplate)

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

    const wb = XLSX.utils.book_new()

    const templateRows = records.map((t) => ({
      id: asStr(t._id || t.id || ''),
      tag: asStr(t.tag || ''),
      type: asStr(t.type || ''),
      title: asStr(t.title || ''),
      system: asStr(t.system || ''),
      status: asStr(t.status || ''),
      spaceId: asStr(t.spaceId || ''),
      responsible: asStr(t.responsible || ''),
      orderDate: toIsoDateOnly(t.orderDate),
      installationDate: toIsoDateOnly(t.installationDate),
      balanceDate: toIsoDateOnly(t.balanceDate),
      testDate: toIsoDateOnly(t.testDate),
      tags: Array.isArray(t.tags) ? t.tags.map((x) => asStr(x).trim()).filter(Boolean).join(', ') : asStr(t.tags || ''),
      description: asStr(t.description || ''),
      template: asStr(t.template || ''),
      projectId: asStr(t.projectId || ''),
    }))
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(templateRows), 'Templates')

    const attrRows = []
    const compRows = []
    const checklistQuestionRows = []
    const fptRows = []

    for (const t of records) {
      const tag = asStr(t.tag || '').trim()
      if (!tag) continue

      const attrs = normalizeKv(t.attributes || (t.metadata && t.metadata.attributes))
      for (const a of attrs) {
        attrRows.push({ templateTag: tag, key: a.key, value: asStr(a.value) })
      }

      const comps = Array.isArray(t.components) ? t.components : []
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
          templateTag: tag,
          componentIndex: ci,
          componentTag: asStr(c.tag || ''),
          type: asStr(c.type || ''),
          title: asStr(c.title || ''),
          status: asStr(c.status || ''),
          notes: asStr(c.notes || ''),
          Attributes: attrsText,
        })
      }

      const sections = Array.isArray(t.checklists) ? t.checklists : []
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
          templateTag: tag,
          checklistIndex: si,
          checklistNumber: sec.number ?? '',
          checklistTitle: asStr(sec.title || ''),
          checklistType: asStr(sec.type || ''),
          checklistSystem: asStr(sec.system || ''),
          checklistResponsible: asStr(sec.responsible || ''),
          Questions: formatQuestionsPipeTable(questions),
        })
      }

      const tests = Array.isArray(t.functionalTests) ? t.functionalTests : []
      for (let ti = 0; ti < tests.length; ti++) {
        const ft = tests[ti] || {}
        const oprIds = Array.isArray(ft.oprItemIds) ? ft.oprItemIds.map((x) => asStr(x).trim()).filter(Boolean) : []
        const base = {
          templateTag: tag,
          functionalTestIndex: ti,
          functionalTestNumber: ft.number ?? '',
          kind: asStr(ft.kind || ''),
          name: asStr(ft.name || ''),
          pass: ft.pass === true ? 'pass' : (ft.pass === false ? 'fail' : (asStr(ft.pass || '') || '')),
          notes: asStr(ft.notes || ''),
          description: asStr(ft.description || ''),
          oprItemIds: oprIds.join(', '),
        }

        const table = (ft && typeof ft === 'object') ? ft.table : null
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

        const steps = Array.isArray(ft.rows) ? ft.rows : []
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
    res.setHeader('Content-Disposition', 'attachment; filename="templates-export.xlsx"')
    res.status(200).send(buf)
  } catch (error) {
    console.error('[templates] export error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to export templates' })
  }
})

// Read by project
router.get('/project/:projectId', auth, requireObjectIdParam('projectId'), requirePermission('templates.read', { projectParam: 'projectId' }), requireFeature('templates'), async (req, res) => {
  try {
    const projectId = req.params.projectId
    // The offline copy needs the checklists and components to make equipment from.
    const includeDetails = String(req.query.includeDetails || '') === '1'
    const list = await Template.find({ projectId }).select(includeDetails ? '-logs -photos' : LIGHT_FIELDS).lean();

    const templateIds = list.map(t => t && t._id).filter(Boolean)
    let instancesById = new Map()
    let countById = new Map()
    if (templateIds.length) {
      const instancesAgg = await Equipment.aggregate([
        { $match: { projectId: new mongoose.Types.ObjectId(projectId), template: { $in: templateIds } } },
        { $group: { _id: '$template', count: { $sum: 1 } } },
      ])
      instancesById = new Map(instancesAgg.map(a => [String(a && a._id), a && a.count ? a.count : 0]))

      const countAgg = await Template.aggregate([
        { $match: { _id: { $in: templateIds } } },
        { $project: {
          componentsCount: { $size: { $ifNull: ['$components', []] } },
          checklistsCount: { $size: { $ifNull: ['$checklists', []] } },
          functionalTestsCount: { $size: { $ifNull: ['$functionalTests', []] } },
        } },
      ])
      countById = new Map(countAgg.map(a => [String(a._id), a]))
    }

    res.status(200).send(list.map(t => ({
      ...toPlainTemplate(t),
      instancesCount: instancesById.get(String(t && t._id)) || 0,
      componentsCount: countById.get(String(t && t._id))?.componentsCount || 0,
      checklistsCount: countById.get(String(t && t._id))?.checklistsCount || 0,
      functionalTestsCount: countById.get(String(t && t._id))?.functionalTestsCount || 0,
    })));
  } catch (error) {
    console.error('[templates] list by project error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load templates' });
  }
});

// Middleware to look up template and add projectId to request for RBAC
const lookupTemplateProject = async (req, res, next) => {
  try {
    const template = await Template.findById(req.params.id).lean();
    if (!template) return res.status(404).send({ error: 'Template not found' });
    req.body.projectId = template.projectId;
    req.params.projectId = template.projectId;
    next();
  } catch (error) {
    res.status(500).send({ error: 'Error looking up template project' });
  }
};

// Read one
router.get('/:id', auth, requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.read', { projectParam: 'projectId' }), requireFeature('templates'), async (req, res) => {
  try {
    const rec = await Template.findById(req.params.id);
    if (!rec) return res.status(404).send();

    // Include doc-backed counts for Azure Photos/Attachments tabs.
    // These folders are created lazily by the UI, so missing folder => count 0.
    const projectId = String(req.params.projectId || '')
    const templateId = String(req.params.id || '')
    const photosPath = `Photos/Template/${templateId}`
    const attachmentsPath = `Attachments/Template/${templateId}`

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
      ...toPlainTemplate(rec),
      docsPhotosCount: Number(docsPhotosCount || 0),
      docsAttachmentsCount: Number(docsAttachmentsCount || 0),
    });
  } catch (error) {
    console.error('[templates] get error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load template' });
  }
});

// What happened to a template
router.get('/:id/logs', auth, requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.read', { projectParam: 'projectId' }), requireFeature('templates'), readLogs('templates'))

// Update
router.patch('/:id', auth, requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), async (req, res) => {
  try {
    const incoming = pickTemplatePayload(req.body)
    // Never allow changing template ownership via patch
    delete incoming.projectId
    delete incoming.photos
    delete incoming.attachments
    delete incoming.issues

    if (typeof incoming.description === 'string') {
      incoming.description = sanitizeHtml(String(incoming.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.labels === 'string') {
      incoming.labels = sanitizeHtml(String(incoming.labels), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.metadata === 'string') {
      incoming.metadata = sanitizeHtml(String(incoming.metadata), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    const before = await Template.findById(req.params.id)
    const rec = await Template.findByIdAndUpdate(req.params.id, incoming, { new: true, runValidators: true });
    if (!rec) return res.status(404).send();
    await logUpdated('templates', before, rec, req.user)
    res.status(200).send(toPlainTemplate(rec));
  } catch (error) {
    console.error('[templates] update error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to update template' });
  }
});

// Push template structure down to the equipment instances built from it.
//
// Structure only: checklist/FPT/component shape and attribute keys sync; the
// instance keeps its own identity (title, description, status, system, location)
// and every recorded answer, test result and attribute value. See
// utils/templatePush.js for the merge rules.
//
// This lives server-side so the whole push for one instance is a single atomic
// write. The previous client-side version fired six PATCHes per instance with
// their errors swallowed, which could leave an instance half-overwritten.
const MAX_PUSH_TARGETS = 500

router.post(
  '/:id/push',
  auth,
  requireObjectIdParam('id'),
  lookupTemplateProject,
  requirePermission('equipment.update', { projectParam: 'projectId' }),
  requirePermission('equipment.checklists.update', { projectParam: 'projectId' }),
  requirePermission('equipment.functionalTests.update', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('templates'),
  async (req, res) => {
    try {
      const templateId = String(req.params.id)
      const template = await Template.findById(templateId).lean()
      if (!template) return res.status(404).send({ error: 'Template not found' })

      const rawIds = Array.isArray(req.body && req.body.equipmentIds) ? req.body.equipmentIds : null
      if (!rawIds || rawIds.length === 0) {
        return res.status(400).send({ error: 'equipmentIds is required' })
      }
      if (rawIds.length > MAX_PUSH_TARGETS) {
        return res.status(400).send({ error: `Cannot push to more than ${MAX_PUSH_TARGETS} instances at once` })
      }

      const ids = []
      for (const raw of rawIds) {
        const value = String(raw == null ? '' : raw).trim()
        if (!isObjectId(value)) return res.status(400).send({ error: 'Invalid equipmentId' })
        if (!ids.includes(value)) ids.push(value)
      }

      // Only ever touch equipment that is in the template's own project and already
      // linked to this template. A stray id is reported back as skipped rather than
      // silently adopted into the template.
      const targets = await Equipment.find({
        _id: { $in: ids },
        projectId: template.projectId,
        template: templateId,
      })

      const updated = []
      for (const equipment of targets) {
        const merged = buildInstanceUpdate(template, equipment.toObject())
        equipment.checklists = merged.checklists
        equipment.functionalTests = merged.functionalTests
        equipment.components = merged.components
        equipment.attributes = merged.attributes
        equipment.markModified('checklists')
        equipment.markModified('functionalTests')
        equipment.markModified('components')
        // eslint-disable-next-line no-await-in-loop
        await equipment.save()
        updated.push(String(equipment._id))
      }

      const templateName = template.tag || template.title
      await logMany('equipment', updated, template.projectId, req.user, {
        action: 'update',
        message: `Changes from template ${templateName} applied`,
        projectMessage: `Template ${templateName} applied to equipment: ${updated.length}`,
      })

      const skipped = ids.filter((id) => !updated.includes(id))
      res.status(200).send({ pushed: updated.length, updated, skipped })
    } catch (error) {
      console.error('[templates] push error', error && (error.stack || error.message || error))
      res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to push template changes' })
    }
  }
)

// Delete
router.delete('/:id', auth, requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.delete', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), async (req, res) => {
  try {
    const rec = await Template.findByIdAndDelete(req.params.id);
    if (!rec) return res.status(404).send();
    // Best-effort remove from project
    try {
      const project = await Project.findById(rec.projectId);
      if (project && Array.isArray(project.templates)) {
        project.templates.pull(rec._id);
        await project.save();
      }
    } catch (_) {}
    // Cascade: unset Equipment.template refs so equipment doesn't point at a
    // dead template.
    try {
      await cascadeTemplate(rec._id);
    } catch (cascadeErr) {
      console.warn('[templates.delete] cascade failed', cascadeErr && cascadeErr.message ? cascadeErr.message : cascadeErr);
    }
    await logDeleted('templates', rec, req.user)
    res.status(200).send(toPlainTemplate(rec));
  } catch (error) {
    console.error('[templates] delete error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to delete template' });
  }
});

// Photos upload
router.post('/:id/photos', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), uploadLimiter, upload.array('photos', 16), async (req, res) => {
  try {
    const rec = await Template.findById(req.params.id);
    if (!rec) return res.status(404).send({ error: 'Template not found' });

    const existingCount = Array.isArray(rec.photos) ? rec.photos.length : 0;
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
      rec.photos = Array.isArray(rec.photos) ? rec.photos : []
      rec.photos.push({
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

    await rec.save();
    res.status(200).send(toPlainTemplate(rec));
  } catch (error) {
    console.error('[templates] upload photos error', error);
    res.status(500).send({ error: 'Upload failed' });
  }
});

// Remove photo
router.delete('/:id/photos/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10)
    const rec = await Template.findById(req.params.id)
    if (!rec) return res.status(404).send({ error: 'Template not found' })
    const arr = Array.isArray(rec.photos) ? rec.photos : []
    if (idx >= arr.length) return res.status(400).send({ error: 'Photo index out of range' })
    arr.splice(idx, 1)
    rec.photos = arr
    await rec.save()
    res.status(200).send(toPlainTemplate(rec))
  } catch (error) {
    console.error('[templates] remove photo error', error)
    res.status(500).send({ error: 'Failed to remove photo' })
  }
})

// Update photo metadata
router.patch('/:id/photos/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10)
    const rec = await Template.findById(req.params.id)
    if (!rec) return res.status(404).send({ error: 'Template not found' })
    const arr = Array.isArray(rec.photos) ? rec.photos : []
    if (idx >= arr.length) return res.status(400).send({ error: 'Photo index out of range' })
    if (typeof req.body.caption === 'string') {
      arr[idx].caption = String(req.body.caption).slice(0, 500)
    }
    rec.photos = arr
    await rec.save()
    res.status(200).send(toPlainTemplate(rec))
  } catch (error) {
    console.error('[templates] update photo meta error', error)
    res.status(500).send({ error: 'Failed to update photo' })
  }
})

// Upload attachments
router.post('/:id/attachments', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), uploadLimiter, uploadDocs.array('attachments', 16), async (req, res) => {
  try {
    const rec = await Template.findById(req.params.id);
    if (!rec) return res.status(404).send({ error: 'Template not found' });

    const incoming = Array.isArray(req.files) ? req.files : [];
    if (incoming.length === 0) return res.status(400).send({ error: 'No files uploaded' });

    let useS3 = !!process.env.S3_BUCKET;
    const urls = [];
    if (useS3) {
      let S3Client, PutObjectCommand;
      try { ({ S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')); }
      catch (e) { console.warn('[templates] S3 not installed; falling back to local'); useS3 = false; }
      if (useS3) {
        const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
        for (const f of incoming) {
          if (!ALLOWED_DOC_MIME.has(f.mimetype)) return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
          const key = `templates/${rec._id}/${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, Body: f.buffer, ContentType: f.mimetype }));
          const base = process.env.S3_PUBLIC_BASE || `https://${process.env.S3_BUCKET}.s3.amazonaws.com`;
          urls.push({ filename: f.originalname, url: `${base}/${key}`, type: f.mimetype });
        }
      }
    }
    if (!useS3) {
      const dir = path.join(__dirname, '..', 'uploads', 'templates', String(rec._id));
      ensureDir(dir);
      for (const f of incoming) {
        if (!ALLOWED_DOC_MIME.has(f.mimetype)) return res.status(400).send({ error: `Unsupported file type: ${f.mimetype}` });
        const safeName = `${Date.now()}-${f.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const fullPath = path.join(dir, safeName);
        fs.writeFileSync(fullPath, f.buffer);
        const base = getBackendBaseUrl(req);
        const url = `${base}/uploads/templates/${rec._id}/${safeName}`;
        urls.push({ filename: f.originalname, url, type: f.mimetype });
      }
    }

    rec.attachments = Array.isArray(rec.attachments) ? rec.attachments : []
    for (const u of urls) rec.attachments.push({ filename: u.filename, url: u.url, type: u.type, uploadedBy: req.user ? req.user._id : undefined, createdAt: new Date() });
    await rec.save();
    res.status(200).send(toPlainTemplate(rec));
  } catch (error) {
    console.error('[templates] attachments upload error', error && (error.stack || error.message || error));
    res.status(500).send({ error: 'Upload failed' });
  }
});

// Remove attachment
router.delete('/:id/attachments/:index', auth, requireNotDisabled('uploads'), requireObjectIdParam('id'), requireIntParam('index', { min: 0 }), lookupTemplateProject, requirePermission('templates.update', { projectParam: 'projectId' }), requireActiveProject, requireFeature('templates'), async (req, res) => {
  try {
    const idx = parseInt(req.params.index, 10);
    const rec = await Template.findById(req.params.id);
    if (!rec) return res.status(404).send({ error: 'Template not found' });
    const arr = Array.isArray(rec.attachments) ? rec.attachments : [];
    if (idx >= arr.length) return res.status(400).send({ error: 'Attachment index out of range' });
    const [removed] = arr.splice(idx, 1);
    rec.attachments = arr;
    await rec.save();

    tryDeleteLocalUpload({ url: removed && removed.url, prefix: `templates/${req.params.id}` })
    res.status(200).send(toPlainTemplate(rec));
  } catch (error) {
    console.error('[templates] remove attachment error', error);
    res.status(500).send({ error: 'Failed to remove attachment' });
  }
});

module.exports = router;
