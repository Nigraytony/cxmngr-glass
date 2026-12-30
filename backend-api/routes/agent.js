/**
 * CXMA Agent route — /api/agent
 *
 * POST /chat                — start a job for the project's Agent; it runs in
 *                             the background (utils/agentRuns.js).
 * GET  /runs/:runId         — progress of a job, polled by the chat.
 * POST /runs/:runId/stop    — stop a job.
 * GET  /history             — per-project chat history, plus the job in progress.
 *
 * Prompt: utils/agentPrompt.js. Tools: utils/agentTools.js (+ agentContent.js
 * for checklist / test / component / attribute edits on templates and equipment).
 *
 * Security:
 *  - auth + requireFeature('ai') + requireActiveProject (premium-only)
 *  - All DB operations in the executor are scoped to the authenticated projectId
 */

const express = require('express')
const multer = require('multer')
const router = express.Router()
const { auth } = require('../middleware/auth')
const { requireFeature } = require('../middleware/planGuard')
const { requireActiveProject } = require('../middleware/subscription')
const { rateLimit } = require('../middleware/rateLimit')
const { requireNotDisabled } = require('../middleware/killSwitch')
const { isObjectId, requireBodyField, requireObjectIdBody } = require('../middleware/validate')
const { ProviderError, projectConnection } = require('../utils/ai')
const Project = require('../models/project')
const { latestMessages, MAX_KEPT_MESSAGES } = require('../utils/agentChats')
const AgentRun = require('../models/agentRun')
const { stepsFromStorage } = require('../utils/agentSteps')
const { RunError, startRun, stopRun, findActiveRun, deleteChat, runForClient } = require('../utils/agentRuns')
const { isProjectMember } = require('../utils/projectMembership')

const MAX_PDF_FILES = 3
const MAX_PDF_BYTES = 10 * 1024 * 1024 // 10 MB per file

// Accepted attachment types. PDFs and images go to the model natively (document
// / image blocks); Office + text files are extracted to text server-side.
const ACCEPTED_FILE_RE = /\.(pdf|png|jpe?g|gif|webp|docx|xlsx|xls|csv|txt|md|json|log|tsv)$/i
const ACCEPTED_MIME = new Set([
  'application/pdf',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
  'application/vnd.ms-excel', // .xls
  'text/csv', 'text/plain', 'text/markdown', 'application/json', 'text/tab-separated-values',
])

const uploadFiles = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES, files: MAX_PDF_FILES },
  fileFilter: (_req, file, cb) => {
    const ok = ACCEPTED_MIME.has(file.mimetype) || ACCEPTED_FILE_RE.test(file.originalname || '')
    cb(ok ? null : new Error('Unsupported file type. Accepted: PDF, images, Word, Excel, CSV, and text files.'), ok)
  },
})

// Extracted-text cap per file so a huge spreadsheet/doc can't blow the context window.
const MAX_EXTRACTED_CHARS = 100_000

// Turn one uploaded file into Claude-shaped canonical content block(s):
//  - PDF       -> document block (sent to the model natively)
//  - image/*   -> image block (vision)
//  - .docx     -> mammoth text extraction -> text block
//  - .xls(x)   -> xlsx -> per-sheet CSV -> text block
//  - text-ish  -> utf8 -> text block
async function fileToBlocks(f) {
  const name = (f.originalname && String(f.originalname)) || 'file'
  const ext = (name.split('.').pop() || '').toLowerCase()
  const mime = String(f.mimetype || '').toLowerCase()
  const b64 = () => f.buffer.toString('base64')
  const textBlock = (label, text) => ({
    type: 'text',
    text: `--- Attached file: ${name} (${label}) ---\n${String(text || '').slice(0, MAX_EXTRACTED_CHARS)}\n--- end of ${name} ---`,
  })

  if (mime === 'application/pdf' || ext === 'pdf') {
    return [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64() }, filename: name }]
  }
  if (mime.startsWith('image/') || /^(png|jpe?g|gif|webp)$/.test(ext)) {
    const mediaType = mime.startsWith('image/') ? mime : (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`)
    return [{ type: 'image', source: { type: 'base64', media_type: mediaType, data: b64() } }]
  }
  if (ext === 'docx' || mime.includes('wordprocessingml')) {
    try {
      const mammoth = require('mammoth')
      const { value } = await mammoth.extractRawText({ buffer: f.buffer })
      return [textBlock('Word document', value)]
    } catch (e) {
      return [textBlock('Word document — extraction failed', '')]
    }
  }
  if (ext === 'xlsx' || ext === 'xls' || mime.includes('spreadsheetml') || mime.includes('ms-excel')) {
    try {
      const XLSX = require('xlsx')
      const wb = XLSX.read(f.buffer, { type: 'buffer' })
      const sheets = wb.SheetNames.map((sn) => `# Sheet: ${sn}\n${XLSX.utils.sheet_to_csv(wb.Sheets[sn])}`).join('\n\n')
      return [textBlock('spreadsheet', sheets)]
    } catch (e) {
      return [textBlock('spreadsheet — extraction failed', '')]
    }
  }
  // csv / txt / md / json / log / tsv and anything else accepted -> plain text
  return [textBlock('text file', f.buffer.toString('utf8'))]
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v))
}

// The caller must belong to the project in body/query.projectId.
async function requireMember(req, res, next) {
  try {
    const named = [req.body && req.body.projectId, req.query && req.query.projectId].map((v) => asString(v).trim()).filter(Boolean)
    const projectId = named[0]
    if (!isObjectId(projectId) || named.some((id) => id !== projectId)) return res.status(400).json({ error: 'Valid projectId is required' })
    if (req.params.runId && !isObjectId(req.params.runId)) return res.status(400).json({ error: 'Invalid run id' })
    const project = await Project.findById(projectId).select('team users').lean()
    if (!project) return res.status(404).json({ error: 'Project not found' })
    if (!isProjectMember(project, req.user)) return res.status(403).json({ error: 'Forbidden' })
    req.agentProjectId = projectId
    req.agentUserId = req.user._id || req.user.id
    return next()
  } catch (err) {
    console.error('[agent] access check error', err && (err.stack || err.message))
    return res.status(500).json({ error: 'Agent request failed' })
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// GET /api/agent/history?projectId=...&limit=...
router.get(
  '/history',
  auth,
  requireNotDisabled('ai'),
  requireActiveProject,
  requireFeature('ai'),
  rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'agent-history' }),
  requireMember,
  async (req, res) => {
    try {
      const projectId = req.agentProjectId
      const rawLimit = parseInt(req.query && req.query.limit) || 50
      const limit = Math.min(MAX_KEPT_MESSAGES, Math.max(1, rawLimit))

      // The run first: if it finishes in between, its reply is in the messages.
      const run = await findActiveRun(projectId, req.agentUserId)
      const messages = await latestMessages({ projectId, userId: req.agentUserId, limit })

      return res.json({
        messages: messages.reverse().map((m) => (
          m.role === 'assistant' ? { ...m, toolResults: stepsFromStorage(m.toolResults) } : m
        )),
        run: run ? runForClient(run) : null,
      })
    } catch (err) {
      console.error('[agent] history error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Failed to load history' })
    }
  }
)

// DELETE /api/agent/history?projectId=... deletes the caller's own chat
router.delete(
  '/history',
  auth,
  requireMember,
  async (req, res) => {
    try {
      if (!await deleteChat(req.agentProjectId, req.agentUserId)) {
        return res.status(409).json({ error: 'The Agent is still working on your request. Stop it first, or wait for it to finish.', code: 'AGENT_BUSY' })
      }
      return res.json({ ok: true })
    } catch (err) {
      console.error('[agent] delete history error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Failed to delete the conversation' })
    }
  }
)

// GET /api/agent/runs/:runId?projectId=...&rev=...
// Answers { unchanged: true } while nothing happened since `rev`.
router.get(
  '/runs/:runId',
  auth,
  // Polled every second or two, and an office shares one IP address.
  rateLimit({ windowMs: 60_000, max: 1200, keyPrefix: 'agent-run' }),
  requireMember,
  async (req, res) => {
    try {
      const run = await AgentRun.findOne({ _id: req.params.runId, projectId: req.agentProjectId, userId: req.agentUserId }).lean()
      if (!run) return res.status(404).json({ error: 'Run not found' })
      if (Number(req.query.rev) === run.rev) return res.json({ unchanged: true })
      return res.json({ run: runForClient(run) })
    } catch (err) {
      console.error('[agent] run error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Failed to load progress' })
    }
  }
)

// POST /api/agent/runs/:runId/stop { projectId }
router.post(
  '/runs/:runId/stop',
  auth,
  requireMember,
  async (req, res) => {
    try {
      const run = await stopRun(req.agentProjectId, req.params.runId, req.agentUserId)
      if (!run) return res.status(404).json({ error: 'Run not found' })
      return res.json({ run: runForClient(run) })
    } catch (err) {
      console.error('[agent] stop error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Could not stop the Agent' })
    }
  }
)

// POST /api/agent/chat → 202 { run }
// Accepts both application/json and multipart/form-data.
// JSON body:      { projectId, message }
// multipart form: projectId, message, files[] (up to 3 files, 10 MB each:
//                 PDF, images, Word/Excel, CSV, text)
router.post(
  '/chat',
  auth,
  requireNotDisabled('ai'),
  (req, res, next) => {
    const ct = asString(req.headers && req.headers['content-type']).toLowerCase()
    if (ct.startsWith('multipart/form-data')) {
      return uploadFiles.array('files', MAX_PDF_FILES)(req, res, (err) => {
        if (err) {
          const msg = err && err.message ? err.message : 'Upload failed'
          return res.status(400).json({ error: msg })
        }
        return next()
      })
    }
    return next()
  },
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requireActiveProject,
  requireFeature('ai'),
  rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'agent-chat' }),
  requireMember,
  async (req, res) => {
    try {
      const projectId = req.agentProjectId
      const userMessage = asString(req.body && req.body.message).trim().slice(0, 8000)
      const files = Array.isArray(req.files) ? req.files.filter((f) => f && f.buffer) : []

      if (!userMessage && !files.length) return res.status(400).json({ error: 'message is required' })

      const project = await Project.findById(projectId)
        .select('ai.enabled ai.provider ai.model ai.hasKey ai.keyProvider +ai.apiKey.enc +ai.apiKey.iv +ai.apiKey.tag')
        .lean()
      const ai = (project && project.ai) || {}
      if (!ai.enabled) return res.status(403).json({ error: 'AI is disabled for this project' })

      const { provider } = projectConnection(ai) // throws when no key or model is set up

      const totalBytes = files.reduce((sum, f) => sum + (f && f.buffer ? f.buffer.length : 0), 0)
      if (files.length && provider === 'gemini' && totalBytes > 20 * 1024 * 1024) {
        console.warn('[agent] gemini attachment payload exceeds 20 MB; request may be rejected by the API')
      }

      // Attachments become Claude-shaped content blocks (the canonical
      // intermediate format); each provider adapter translates them.
      const messageText = userMessage || 'Please analyse the attached file(s).'
      const fileBlocks = []
      for (const f of files) {
        try {
          // eslint-disable-next-line no-await-in-loop
          fileBlocks.push(...await fileToBlocks(f))
        } catch (e) {
          console.warn('[agent] failed to process attachment', f && f.originalname, e && e.message)
        }
      }

      const attachmentSuffix = files.length ? ` (📎 ${files.length} file${files.length === 1 ? '' : 's'} attached)` : ''
      const run = await startRun({
        projectId,
        userId: req.agentUserId,
        request: messageText,
        displayText: messageText + attachmentSuffix,
        fileBlocks,
      })
      return res.status(202).json({
        run: runForClient(run),
        // Shown by app versions from before background runs (e.g. an older desktop app).
        message: 'I\'ve started on this and will keep working in the background. Reopen this page in a few minutes to see the result, or update the app to follow along.',
      })
    } catch (err) {
      if (err instanceof RunError || err instanceof ProviderError) {
        return res.status(err.status || 500).json({ error: err.message, code: err.code })
      }
      console.error('[agent] chat error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Agent request failed', reqId: req.id || null })
    }
  }
)

module.exports = router
