/**
 * CXMA Agent route — /api/agent
 *
 * POST /chat    — one agent turn: loads history, runs the tool-use loop for the
 *                 project's provider (utils/agentRunner.js) and streams progress
 *                 back as Server-Sent Events when the client asks for them.
 * GET  /history — per-project chat history (most recent N messages).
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
const { decryptString } = require('../utils/encryption')
const Project = require('../models/project')
const AssistantChatMessage = require('../models/assistantChatMessage')
const { getToolLabel } = require('../utils/agentTools')
const { runAgent } = require('../utils/agentRunner')
const { STATIC_PROMPT, buildProjectSnapshot } = require('../utils/agentPrompt')

const MAX_HISTORY_MESSAGES = 30 // prior messages replayed as context
// Per-call ceiling on a raw provider fetch (kept for the helper tests).
const PROVIDER_CALL_TIMEOUT_MS = Number(process.env.AGENT_PROVIDER_TIMEOUT_MS) || 120_000
// SSE keepalive — emitted while a provider call is in flight so the streamed
// connection keeps sending bytes and never goes idle long enough for Azure's
// ~230s HTTP ceiling to cut it.
const SSE_HEARTBEAT_MS = 15_000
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

function isProjectMember(project, user) {
  try {
    if (!project || !user) return false
    const role = asString(user.role).toLowerCase()
    if (role === 'globaladmin' || role === 'superadmin') return true
    const userId = asString(user._id || user.id)
    const email = asString(user.email).toLowerCase()
    const team = Array.isArray(project.team) ? project.team : []
    const users = Array.isArray(project.users) ? project.users : []
    if (userId && users.some((u) => asString(u) === userId)) return true
    return team.some((m) => {
      const mid = asString(m && (m._id || m.id))
      const memail = asString(m && m.email).toLowerCase()
      return (userId && mid && mid === userId) || (email && memail && memail === email)
    })
  } catch (_) {
    return false
  }
}

function normalizeProvider(v) {
  const p = asString(v).trim().toLowerCase()
  if (p === 'google' || p === 'gemini') return 'gemini'
  if (p === 'anthropic' || p === 'claude') return 'claude'
  return 'openai'
}

const DEFAULT_MODELS = {
  claude: 'claude-opus-5-5',
  gemini: 'gemini-3.7-flash',
  openai: 'gpt-4o',
}

// Claude models from before adaptive thinking (3.x, and 4.0–4.5 Sonnet/Opus —
// claude-sonnet-4-5 was the settings page's old default) move to the current
// default. Retired Gemini 1.x IDs likewise.
const LEGACY_CLAUDE_RE = /^claude-(?:3|2|instant|(?:sonnet|opus)-4(?:-[0-5])?(?:-\d{8})?$)/i
const LEGACY_GEMINI_RE = /^gemini-1\./i

function resolveModel(provider, projectAi) {
  const chosen = asString(projectAi && projectAi.model).trim()
  if (provider === 'claude') {
    const raw = chosen || asString(process.env.ANTHROPIC_MODEL).trim() || DEFAULT_MODELS.claude
    return LEGACY_CLAUDE_RE.test(raw) ? DEFAULT_MODELS.claude : raw
  }
  if (provider === 'gemini') {
    const raw = chosen || asString(process.env.GEMINI_MODEL).trim() || DEFAULT_MODELS.gemini
    return LEGACY_GEMINI_RE.test(raw) ? DEFAULT_MODELS.gemini : raw
  }
  return chosen || asString(process.env.OPENAI_MODEL).trim() || DEFAULT_MODELS.openai
}

function serverKeyFor(provider) {
  if (provider === 'gemini') return asString(process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '').trim()
  if (provider === 'claude') return asString(process.env.ANTHROPIC_API_KEY || '').trim()
  return asString(process.env.OPENAI_API_KEY || '').trim()
}

// fetch() wrapper that aborts a call exceeding the per-call budget and turns
// the abort into a clean 504.
async function fetchWithTimeout(url, options, timeoutMs = PROVIDER_CALL_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR')) {
      const err = new Error('The AI provider took too long to respond and the request timed out. Try again, or break the request into smaller steps.')
      err.status = 504
      throw err
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

// Write one Server-Sent Event frame. No-ops once the socket is gone so a
// client that navigated away can't crash the run.
function sseSend(res, event) {
  if (!res || res.writableEnded || res.destroyed) return
  try {
    res.write(`data: ${JSON.stringify(event)}\n\n`)
    if (typeof res.flush === 'function') res.flush()
  } catch (_) { /* socket closed mid-write */ }
}

function sseComment(res, text) {
  if (!res || res.writableEnded || res.destroyed) return
  try { res.write(`: ${text}\n\n`) } catch (_) { /* ignore */ }
}

// Replay an assistant turn with the ledger of what its tools ACTUALLY did,
// including record ids. History stores text only; without the ledger the
// model on the next turn can't find the records it just made ("now add tests
// to that AHU") and may imitate past prose without calling tools.
function groundAssistantContent(doc) {
  const text = asString(doc && doc.content)
  if (!doc || doc.role !== 'assistant' || !Array.isArray(doc.toolResults)) return text
  const tr = doc.toolResults
  if (!tr.length) return `${text}\n\n[history note: no tools ran in this turn — nothing was created, changed or deleted.]`
  const parts = tr.slice(0, 60).map((t) => {
    const label = getToolLabel(t.tool) || asString(t.tool)
    const nm = t.name ? ` "${t.name}"` : ''
    const id = t.id ? ` (id ${t.id})` : ''
    return t.success ? `${label}${nm}${id} ✓` : `${label}${nm} ✗ failed${t.error ? `: ${asString(t.error).slice(0, 120)}` : ''}`
  })
  return `${text}\n\n[history note: tools run in this turn: ${parts.join('; ')}]`
}

function ledgerForStorage(toolResults) {
  return (toolResults || []).slice(0, 80).map((t) => ({
    tool: asString(t && t.tool),
    name: asString((t && t.name) || ''),
    id: asString((t && t.record && t.record._id) || ''),
    success: Boolean(t && t.success),
    error: t && t.error ? asString(t.error).slice(0, 200) : '',
  }))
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
  async (req, res) => {
    try {
      const projectId = asString(req.query && req.query.projectId).trim()
      if (!projectId || !isObjectId(projectId)) return res.status(400).json({ error: 'Valid projectId is required' })

      const project = await Project.findById(projectId).select('team users').lean()
      if (!project) return res.status(404).json({ error: 'Project not found' })
      if (!isProjectMember(project, req.user)) return res.status(403).json({ error: 'Forbidden' })

      const rawLimit = parseInt(req.query && req.query.limit) || 50
      const limit = Math.min(100, Math.max(1, rawLimit))

      const messages = await AssistantChatMessage.find({ projectId })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean()

      return res.json({ messages: messages.reverse() })
    } catch (err) {
      console.error('[agent] history error', err && (err.stack || err.message))
      return res.status(500).json({ error: 'Failed to load history' })
    }
  }
)

// POST /api/agent/chat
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
  async (req, res) => {
    // Hoisted so the catch can tear down a half-open SSE stream cleanly.
    let streaming = false
    let heartbeat = null
    try {
      const projectId = asString(req.body && req.body.projectId).trim()
      const userMessage = asString(req.body && req.body.message).trim().slice(0, 8000)
      const files = Array.isArray(req.files) ? req.files.filter((f) => f && f.buffer) : []

      if (!userMessage && !files.length) return res.status(400).json({ error: 'message is required' })

      const project = await Project.findById(projectId)
        .select('name team users ai.enabled ai.provider ai.model ai.hasKey +ai.apiKey.enc +ai.apiKey.iv +ai.apiKey.tag')
        .lean()
      if (!project) return res.status(404).json({ error: 'Project not found' })
      if (!isProjectMember(project, req.user)) return res.status(403).json({ error: 'Forbidden' })

      const ai = project.ai || {}
      if (!ai.enabled) return res.status(403).json({ error: 'AI is disabled for this project' })

      let apiKey = ''
      if (ai.hasKey) {
        try { apiKey = decryptString(ai.apiKey || {}) } catch (e) {
          return res.status(500).json({ error: 'AI key decryption failed' })
        }
      }
      const provider = normalizeProvider(ai.provider)
      if (!apiKey) apiKey = serverKeyFor(provider)
      if (!apiKey) return res.status(501).json({ error: 'AI is not configured (no project key or server key)' })

      const model = resolveModel(provider, ai)

      const totalBytes = files.reduce((sum, f) => sum + (f && f.buffer ? f.buffer.length : 0), 0)
      if (files.length && provider === 'gemini' && totalBytes > 20 * 1024 * 1024) {
        console.warn('[agent] gemini attachment payload exceeds 20 MB; request may be rejected by the API')
      }

      const [historyDocs, snapshot] = await Promise.all([
        AssistantChatMessage.find({ projectId }).sort({ createdAt: -1 }).limit(MAX_HISTORY_MESSAGES).lean(),
        buildProjectSnapshot(project),
      ])
      historyDocs.reverse()

      // Attachments become Claude-shaped content blocks (the canonical
      // intermediate format); each provider loop translates them.
      const messageText = userMessage || 'Please analyse the attached file(s).'
      let newUserContent = messageText
      if (files.length) {
        const fileBlocks = []
        for (const f of files) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const blocks = await fileToBlocks(f)
            for (const b of blocks) fileBlocks.push(b)
          } catch (e) {
            console.warn('[agent] failed to process attachment', f && f.originalname, e && e.message)
          }
        }
        newUserContent = [...fileBlocks, { type: 'text', text: messageText }]
      }

      // History must start with a user message for every provider.
      const replay = historyDocs.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: groundAssistantContent(m) }))
      while (replay.length && replay[0].role !== 'user') replay.shift()
      const messages = [...replay, { role: 'user', content: newUserContent }]

      // Streaming vs buffered response. The frontend opts in with
      // `Accept: text/event-stream`. Errors above still answer with JSON.
      streaming = asString(req.headers && req.headers.accept).includes('text/event-stream')
        || asString(req.query && req.query.stream) === '1'

      let aborted = false
      const abortController = new AbortController()
      if (streaming) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache, no-transform')
        res.setHeader('Connection', 'keep-alive')
        res.setHeader('X-Accel-Buffering', 'no') // ask nginx/Azure not to buffer the stream
        if (typeof req.setTimeout === 'function') req.setTimeout(0)
        if (typeof res.setTimeout === 'function') res.setTimeout(0)
        res.flushHeaders()
        sseComment(res, 'open')
        heartbeat = setInterval(() => sseComment(res, 'ping'), SSE_HEARTBEAT_MS)
        // Client navigated away: stop the in-flight provider call and stop
        // starting new steps. Tool calls already running finish.
        res.on('close', () => {
          if (!res.writableEnded) { aborted = true; abortController.abort() }
        })
      }
      const emit = streaming ? (ev) => sseSend(res, ev) : null

      let result
      try {
        result = await runAgent(provider, {
          apiKey,
          model,
          system: [STATIC_PROMPT, snapshot],
          messages,
          projectId,
          emit,
          isAborted: () => aborted,
          signal: abortController.signal,
        })
      } catch (e) {
        const msg = e && e.message ? e.message : 'AI provider error'
        console.warn('[agent] provider error', provider, model, msg)
        if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
        if (streaming) {
          sseSend(res, { type: 'error', error: msg })
          return res.end()
        }
        return res.status(e && e.status ? e.status : 502).json({ error: msg })
      }
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null }

      const { message: replyText, mood } = result
      const toolResults = result.toolResults || []

      // Persist the user message and the reply with its tool ledger (record
      // ids included) so the next turn can continue from real state.
      const userId = req.user && (req.user._id || req.user.id)
      const attachmentSuffix = files.length ? ` (📎 ${files.length} file${files.length === 1 ? '' : 's'} attached)` : ''
      await AssistantChatMessage.create({ projectId, userId, role: 'user', content: (userMessage || messageText) + attachmentSuffix })
      await AssistantChatMessage.create({
        projectId,
        userId: null,
        role: 'assistant',
        content: replyText,
        toolResults: ledgerForStorage(toolResults),
      })

      // Prune to 300 messages per project
      const count = await AssistantChatMessage.countDocuments({ projectId })
      if (count > 300) {
        const oldest = await AssistantChatMessage.find({ projectId }).sort({ createdAt: 1 }).limit(count - 300).select('_id').lean()
        if (oldest.length) await AssistantChatMessage.deleteMany({ _id: { $in: oldest.map((m) => m._id) } })
      }

      if (streaming) {
        sseSend(res, { type: 'done', message: replyText, mood, toolResults })
        return res.end()
      }
      return res.json({ message: replyText, mood, toolResults })
    } catch (err) {
      console.error('[agent] chat error', err && (err.stack || err.message))
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
      if (streaming || res.headersSent) {
        sseSend(res, { type: 'error', error: 'Agent request failed' })
        try { return res.end() } catch (_) { return undefined }
      }
      return res.status(500).json({ error: 'Agent request failed', reqId: req.id || null })
    }
  }
)

// Exposed for unit tests.
router._internals = { fetchWithTimeout, sseSend, sseComment, resolveModel, groundAssistantContent, ledgerForStorage }

module.exports = router
