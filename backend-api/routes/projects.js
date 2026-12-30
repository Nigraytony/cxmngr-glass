const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Project = require('../models/project');
const User = require('../models/user');
const { requireActiveProject } = require('../middleware/subscription');
const { auth } = require('../middleware/auth');
const { requirePermission, grantProblem, isFullAccessRole } = require('../middleware/rbac');
const { requireNotDisabled } = require('../middleware/killSwitch');
const { rateLimit } = require('../middleware/rateLimit');
const { signOfflineGrant, OFFLINE_GRANT_TTL_DAYS } = require('../utils/jwt');
let stripe = null;
if (process.env.STRIPE_SECRET_KEY) {
  try {
    stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  } catch (e) {
    console.error('[startup] Failed to init Stripe (projects):', e && e.message);
  }
} else {
  console.warn('[startup] STRIPE_SECRET_KEY not set; project billing endpoints disabled.');
}
const { getPlan, requireFeature } = require('../middleware/planGuard');
const { encryptString } = require('../utils/encryption');
const { PROVIDERS, ProviderError, parseProvider, normalizeProvider, resolveModel, hasUsableKey, projectConnection, completeText } = require('../utils/ai');
const { includedAi, includedAiForClient } = require('../utils/aiAllowance')
const { cascadeProject } = require('../utils/cascadeDelete');
const { isObjectId, requireObjectIdParam } = require('../middleware/validate')
const sanitizeHtml = require('sanitize-html')
const { buildSafeRegex } = require('../utils/search')
const { normalizeLogEvent } = require('../utils/logEvent')
const { projectFor } = require('../utils/projectView')
const { isServerProjectEntry, newestFirst, visibleProjectLogs, personName } = require('../utils/recordLog')
const plans = require('../config/plans')
const standardTeamRoles = require('../config/standardTeamRoles')
const { ensureDefaultProjectRoleTemplates } = require('../utils/defaultProjectRoleTemplates')
const { getStripe: getRestoreStripe, canManageBilling, findLiveActiveSubscription, buildRestoreCheckoutUrl } = require('../utils/restoreBilling')
const { INVITED, hasProvenEmail, isGlobalAdmin, isProjectMember, userMatchesTeamMember } = require('../utils/projectMembership')
const restoreStripe = getRestoreStripe()

// Defensive: validate `:id` params everywhere in this router to avoid CastErrors and 500s.
router.param('id', (req, res, next, value) => {
  if (!isObjectId(value)) return res.status(400).send({ error: 'Invalid id' })
  return next()
})

function normalizeShortString(value, { maxLen = 128 } = {}) {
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

function normalizeInviteToken(value) {
  const s = normalizeShortString(value, { maxLen: 128 })
  if (!s) return null
  // tokens are generated via `crypto.randomBytes(20).toString('hex')` (40 hex chars)
  if (!/^[a-f0-9]{40}$/i.test(s)) return null
  return s.toLowerCase()
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildExactCaseInsensitiveRegex(value, { maxLen = 320 } = {}) {
  const s = normalizeShortString(value, { maxLen })
  if (!s) return null
  return new RegExp(`^${escapeRegex(s)}$`, 'i')
}

function isStripeIdLike(value, prefix) {
  const s = normalizeShortString(value, { maxLen: 128 })
  if (!s) return false
  if (prefix && !s.startsWith(prefix)) return false
  if (!/^[a-zA-Z0-9_]+$/.test(s)) return false
  return true
}

function validateProrationBehavior(value) {
  if (value === undefined || value === null || value === '') return null
  const s = String(value).trim()
  const allowed = new Set(['create_prorations', 'always_invoice', 'none'])
  return allowed.has(s) ? s : null
}

function normalizeSortBy(value, allowed, fallback) {
  const s = String(value || '').trim()
  if (!s) return fallback
  return allowed.has(s) ? s : fallback
}

function normalizeSortDir(value) {
  return String(value || '').toLowerCase() === 'asc' ? 1 : -1
}

const LIST_SORT_FIELDS = new Set([
  'updatedAt',
  'createdAt',
  'name',
  'client',
  'project_type',
  'status',
  'startDate',
])

function isSubscriptionActive(project) {
  if (!project) return false
  if (project.isActive === true) return true
  const status = String(project.stripeSubscriptionStatus || '').toLowerCase()
  return ['active', 'trialing', 'past_due'].includes(status)
}

async function requireProjectMember(req, res, next) {
  try {
    const projectId = String(req.params.id || '').trim()
    if (!projectId) return res.status(400).send({ error: 'Project id is required' })
    if (!mongoose.Types.ObjectId.isValid(projectId)) return res.status(400).send({ error: 'Invalid project id' })
    const project = await Project.findById(projectId).select('team users').lean()
    if (!project) return res.status(404).send({ error: 'Project not found' })
    if (!isProjectMember(project, req.user)) return res.status(403).send({ error: 'Forbidden' })
    return next()
  } catch (e) {
    return res.status(500).send({ error: 'Failed to authorize project access' })
  }
}

// Runs `fn(session)` in a transaction, or with no session where the database
// doesn't support them (a standalone server).
async function inTransaction(fn) {
  let isReplica = false
  try {
    const admin = mongoose.connection.db.admin()
    let info = null
    try { info = await admin.command({ hello: 1 }) } catch (e) { info = await admin.command({ isMaster: 1 }) }
    isReplica = !!(info && info.setName)
  } catch (e) { /* treat as standalone */ }
  if (!isReplica) return fn(null)

  const session = await mongoose.startSession()
  try {
    let result
    await session.withTransaction(async () => { result = await fn(session) })
    return result
  } finally {
    session.endSession()
  }
}

// The link proves who owns the address, so it goes nowhere but there: never
// return an invitation's token from the API.
function emailInvite(invite, projectName, inviterName) {
  const acceptUrl = `${process.env.APP_URL || 'http://localhost:5173'}/register?invite=${invite.token}`
  return sendInviteEmail({ to: invite.email, inviterName: inviterName || 'A colleague', projectName, acceptUrl })
}

function ensureTeamCapacity(project) {
  const plan = getPlan(project);
  const limit = plan?.limits?.team || Infinity;
  const current = Array.isArray(project.team) ? project.team.length : 0;
  if (current >= limit) {
    const err = new Error('Team limit reached for current plan');
    err.status = 402;
    err.code = 'PLAN_LIMIT_REACHED';
    err.limit = limit;
    err.current = current;
    throw err;
  }
}

function pickProjectPayload(source) {
  const body = source || {}
  const out = {}
  const allowed = [
    'name',
    'number',
    'po_number',
    'project_type',
    'industry',
    'client',
    'location',
    'building_type',
    'description',
    'settings',
    'reportSettings',
    'photos',
    'documents',
    'logo',
    'meta',
    'tags',
    'startDate',
    'endDate',
    'commissioning_agent',
    'teamRoleOptions',
    // LEED + Cx scope fields surfaced in the Project Settings → Info tab
    // (Commissioning Scope & LEED card). These drive the Final Report's
    // boilerplate templates and the Cx Scope of Work section.
    'leedTarget',
    'leedCertificationLevel',
    'cxScope',
    // Per-project visibility config for the Tasks analytics panel + report.
    // Sanitized below to only the known boolean keys.
    'taskAnalyticsConfig',
  ]
  for (const k of allowed) {
    if (body[k] !== undefined) out[k] = body[k]
  }
  if (out.taskAnalyticsConfig && typeof out.taskAnalyticsConfig === 'object') {
    const src = out.taskAnalyticsConfig
    const known = [
      'statusDonut', 'completionBar', 'tasksByPhase',
      'completedByPhase', 'linkedActivityByPhase',
      'totalCostKpi', 'costByPhase', 'topCostTasks',
    ]
    const clean = {}
    for (const k of known) {
      if (src[k] !== undefined) clean[k] = Boolean(src[k])
    }
    out.taskAnalyticsConfig = clean
  }
  return out
}

function normalizeTierKey(value) {
  const s = String(value || '').trim().toLowerCase()
  if (!s) return ''
  if (s.startsWith('basic')) return 'basic'
  if (s.startsWith('standard')) return 'standard'
  if (s.startsWith('premium')) return 'premium'
  if (s.includes('basic')) return 'basic'
  if (s.includes('standard')) return 'standard'
  if (s.includes('premium')) return 'premium'
  return ''
}

function resolvePlanDefaultsForProject({ stripePriceId, subscriptionTier } = {}) {
  const all = Array.isArray(plans) ? plans : []
  if (stripePriceId) {
    const byPrice = all.find(p => p && String(p.priceId) === String(stripePriceId))
    if (byPrice && byPrice.key && byPrice.features) return { tier: String(byPrice.key), features: byPrice.features }
  }
  const tierKey = normalizeTierKey(subscriptionTier)
  if (tierKey) {
    const byKey = all.find(p => p && String(p.key) === tierKey)
    return { tier: tierKey, features: byKey && byKey.features ? byKey.features : null }
  }
  const basic = all.find(p => p && String(p.key) === 'basic')
  return { tier: 'basic', features: basic && basic.features ? basic.features : null }
}

// Create a new project
router.post('/', auth, async (req, res) => {
  // console.log('Creating project with data:', req.body);
  try {
    const userId = String(req.user && (req.user._id || req.user.id) || '')
    const user = userId ? await User.findById(userId) : null;
    if (!user) {
      return res.status(404).send({ error: 'User not found' });
    }
    delete req.body.userId;
    delete req.body._id;
    // If the creator requested a price/plan during creation, persist it on the
    // project so later checkout/stripe flows can pick it up.
    const incoming = pickProjectPayload(req.body);
    if (req.body && req.body.stripePriceId) {
      const pid = String(req.body.stripePriceId).trim()
      if (!isStripeIdLike(pid, 'price_')) return res.status(400).send({ error: 'Invalid stripePriceId' })
      incoming.stripePriceId = pid
    }

    // Initialize plan tier/features so the UI has deterministic gating on first render.
    // Stripe subscription linking (and future plan changes) are handled elsewhere.
    try {
      const { tier, features } = resolvePlanDefaultsForProject({ stripePriceId: incoming.stripePriceId, subscriptionTier: incoming.subscriptionTier })
      if (tier) incoming.subscriptionTier = tier
      if (features && typeof features === 'object') incoming.subscriptionFeatures = features
    } catch (e) { /* best-effort */ }

    // Sanitize free-form text fields to reduce risk of storing HTML.
    if (typeof incoming.description === 'string') {
      incoming.description = sanitizeHtml(String(incoming.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.location === 'string') {
      incoming.location = sanitizeHtml(String(incoming.location), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // Start the trial at project creation time if not explicitly set.
    if (!incoming.trialStartedAt) incoming.trialStartedAt = new Date();

    // Default per-project team role list (used by UI for role dropdowns).
    if (!Array.isArray(incoming.teamRoleOptions) || incoming.teamRoleOptions.length === 0) {
      incoming.teamRoleOptions = standardTeamRoles.slice()
    }
    // Sanitize/dedupe role names (best-effort).
    if (incoming.teamRoleOptions !== undefined) {
      const arr = Array.isArray(incoming.teamRoleOptions) ? incoming.teamRoleOptions : []
      const out = []
      const seen = new Set()
      for (const r of arr) {
        const s = sanitizeHtml(String(r || ''), { allowedTags: [], allowedAttributes: {} }).trim()
        if (!s) continue
        const key = s.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(s)
        if (out.length >= 60) break
      }
      incoming.teamRoleOptions = out
    }

    // Create a new project with the new schema fields
    const project = new Project(incoming);

    // Seed default project role templates (admin + all standard roles) so every role has editable permissions.
    try { ensureDefaultProjectRoleTemplates(project, { standardRoles: standardTeamRoles }) } catch (e) { /* best-effort */ }
    await project.save();

    // Add project to user's projects array (store minimally to avoid duplication)
    user.projects.push({ _id: project._id, role: 'admin', default: false });
    await user.save();

    // Add the user to the project's users array with admin role
    ensureTeamCapacity(project);
    project.team.push({
      _id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      company: user.contact.company,
      phone: user.contact.phone, // Optional phone number
      role: 'admin', // Default role for the user creating the project
      status: user.status, // Optional status for team members
    });
    await project.save();

    res.status(201).send(await projectFor(req.user, project));
  } catch (error) {
    console.error('[projects] create error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to create project' });
  }
});

// Seed missing standard role templates into an existing project.
// Adds templates by name only (does not overwrite existing).
router.post('/:id/roles/seed-defaults', auth, requireObjectIdParam('id'), requirePermission('projects.roles.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id)
    if (!project) return res.status(404).send({ error: 'Project not found' })
    const { added } = ensureDefaultProjectRoleTemplates(project, { standardRoles: standardTeamRoles })
    if (added > 0) await project.save()
    return res.status(200).send({ added, roleTemplates: project.roleTemplates || [] })
  } catch (err) {
    console.error('seed default role templates error', err)
    return res.status(500).send({ error: 'Failed to seed default role templates' })
  }
})

// Read projects (supports pagination, filtering, search, memberId)
router.get('/', auth, async (req, res) => {
  try {
    // For non-global admins, force membership scoping to the authenticated user.
    // Global admins may pass `memberId` to inspect another user's projects.
    if (!isGlobalAdmin(req.user)) {
      req.query.memberId = String(req.user && (req.user._id || req.user.id) || '')
    }
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = Math.max(1, Math.min(200, Number(req.query.perPage || req.query.limit) || 10));
    const status = req.query.status !== undefined ? normalizeOptionalFilterString(req.query.status, { maxLen: 64 }) : null
    if (status === undefined) return res.status(400).send({ error: 'Invalid status' })
    const includeArchived = String(req.query.includeArchived || '').toLowerCase() === 'true' || String(req.query.includeArchived || '') === '1'
    const search = req.query.search ? String(req.query.search).trim() : null;
    const sortBy = normalizeSortBy(req.query.sortBy, LIST_SORT_FIELDS, null);
    const sortDir = normalizeSortDir(req.query.sortDir);

    const filter = {};
    // Status filter
    if (status) filter.status = status;
    // Default: hide archived projects unless explicitly requested via `includeArchived` or a status filter.
    if (!status && !includeArchived) {
      filter.status = { $ne: 'Archived' }
    }
    // Always hide hard-deleted projects from the list.
    filter.deleted = { $ne: true }

    // Search across name and client and description
    if (search) {
      const regex = buildSafeRegex(search, { maxLen: 128 });
      filter.$or = [
        { name: { $regex: regex } },
        { client: { $regex: regex } },
        { description: { $regex: regex } },
      ];
    }

    // Member filter: require the member to be present in `team` or `users`.
    // Use $elemMatch on team to avoid matching projects that lack a team array.
    if (req.query.memberId) {
      const memberId = String(req.query.memberId);
      const or = [];
      // Prefer ObjectId matches when valid
      if (mongoose.Types.ObjectId.isValid(memberId)) {
        or.push({ team: { $elemMatch: { _id: new mongoose.Types.ObjectId(memberId), status: { $ne: INVITED } } } });
        or.push({ users: new mongoose.Types.ObjectId(memberId) });
      }
      // Also support string-stored ids (defensive)
      or.push({ team: { $elemMatch: { _id: memberId, status: { $ne: INVITED } } } });
      or.push({ users: memberId });

      // Also include projects referenced on the User record (some records
      // may have the user referenced on the user's `projects` array but not
      // in the project's `team` array). This makes the membership filter
      // tolerant of denormalized/inconsistent data.
      try {
        const User = require('../models/user');
        const u = mongoose.Types.ObjectId.isValid(memberId)
          ? await User.findById(memberId).select('projects').lean()
          : null;
        if (u && Array.isArray(u.projects) && u.projects.length) {
          const projIds = u.projects.map((p) => {
            try {
              if (p && (p._id || p.id)) return (p._id || p.id)
              return String(p)
            } catch (e) { return String(p) }
          }).filter(Boolean)
          if (projIds.length) {
            // coerce to ObjectId when possible
            const coerced = projIds.map((pid) => (mongoose.Types.ObjectId.isValid(pid) ? new mongoose.Types.ObjectId(pid) : pid))
            or.push({ _id: { $in: coerced } })
          }
        }
      } catch (e) {
        // best-effort: ignore user lookup failures
      }

      if (filter.$or) {
        // Combine search $or with membership requirement via $and
        filter.$and = [{ $or: filter.$or }, { $or: or }];
        delete filter.$or;
      } else {
        filter.$or = or;
      }
    }

    // Build sort
    let sort = { updatedAt: -1 };
    if (sortBy) {
      const map = { name: 'name', client: 'client', project_type: 'project_type', status: 'status', startDate: 'startDate', createdAt: 'createdAt' };
      const field = map[sortBy] || 'updatedAt';
      sort = {};
      sort[field] = sortDir;
    }

    const total = await Project.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const items = await Project.find(filter)
      .sort(sort)
      .skip((page - 1) * perPage)
      .limit(perPage)
      .lean();

    const shown = await Promise.all(items.map((p) => projectFor(req.user, p)))
    return res.status(200).send({ items: shown, total, page, limit: perPage, totalPages });
  } catch (error) {
    console.error('list projects error', error);
    return res.status(500).send({ error: 'Failed to list projects' });
  }
});

// List pending invites for the authenticated user (case-insensitive email match).
// This route is placed before the '/:id' route so the literal path doesn't get
// interpreted as a project id by the '/:id' handler.
router.get('/my-invites', auth, async (req, res) => {
  try {
    const User = require('../models/user');
    const Invitation = require('../models/invitation');
    const Project = require('../models/project');
    const user = await User.findById(req.user && (req.user._id || req.user.id)).lean();
    if (!user) return res.status(404).send({ error: 'User not found' });
    const emailRegex = buildExactCaseInsensitiveRegex(user.email)
    if (!emailRegex) return res.status(400).send({ error: 'Invalid email' })
    const invites = await Invitation.find({ email: { $regex: emailRegex }, accepted: false })
      .sort({ createdAt: -1 })
      .lean();
    const projectIds = [...new Set(invites.map(i => String(i.projectId)))];
    const projects = await Project.find({ _id: { $in: projectIds } }).select('_id name logo').lean();
    const projMap = Object.fromEntries(projects.map(p => [String(p._id), p]));
    const result = invites.map(i => ({
      id: String(i._id),
      email: i.email,
      createdAt: i.createdAt,
      project: projMap[String(i.projectId)] || { _id: i.projectId },
    }));
    return res.status(200).send(result);
  } catch (err) {
    console.error('my-invites early handler error', err);
    return res.status(500).send({ error: 'Failed to list invitations' });
  }
});

// DB-backed invoices listing for a project (paginated)
router.get('/:id/invoices', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    const Invoice = require('../models/invoice');
    const id = req.params.id;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 10));

    // Ensure project exists
    const project = await Project.findById(id).select('team billingAdminUserId').lean();
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to view billing for this project' });

    const query = { projectId: String(id) };
    const total = await Invoice.countDocuments(query);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const itemsRaw = await Invoice.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const items = (itemsRaw || []).map(inv => ({
      id: inv.invoiceId,
      ts: inv.createdAt ? (new Date(inv.createdAt)).toISOString() : (inv.createdAt ? inv.createdAt : null),
      amount_due: inv.amount_due != null ? inv.amount_due : null,
      currency: inv.currency || null,
      status: inv.status || null,
      hosted_invoice_url: inv.hosted_invoice_url || null,
      description: inv.description || '',
      subscription: inv.subscriptionId || null,
      metadata: inv.metadata || {}
    }));

    return res.json({ items, total, page, limit, totalPages });
  } catch (err) {
    console.error('projects invoices err', err);
    return res.status(500).json({ error: 'Failed to list invoices from DB' });
  }
});

// Read a single project by ID
router.get('/:id', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    // Do not return project logs by default; they can become very large and there
    // is a dedicated paginated endpoint at GET /api/projects/:id/logs.
    const project = await Project.findById(req.params.id).select('-logs');
    if (!project) {
      return res.status(404).send();
    }
    res.status(200).send(await projectFor(req.user, project));
  } catch (error) {
    console.error('[projects] get error', error && (error.stack || error.message || error))
    res.status(500).send({ error: 'Failed to load project' });
  }
});

// Update a project by ID
router.put('/:id', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const incoming = pickProjectPayload(req.body)
    // Prevent accidental updates to sensitive/system fields via generic project update
    delete incoming.trialStartedAt
    delete incoming.ai
    delete incoming.team
    delete incoming.users
    delete incoming.activities
    delete incoming.issues
    delete incoming.equipment
    delete incoming.templates
    delete incoming.tasks
    delete incoming.spaces
    delete incoming.roleTemplates
    delete incoming.logs
    delete incoming.billingAdminUserId
    delete incoming.billingAdminSetBy
    delete incoming.billingAdminSetAt
    delete incoming.stripeSubscriptionId
    delete incoming.stripePriceId
    delete incoming.stripeSubscriptionStatus
    delete incoming.stripeCurrentPeriodEnd
    delete incoming.stripeCancelAtPeriodEnd
    delete incoming.stripeCanceledAt
    delete incoming.stripeIsPastDue
    delete incoming.stripeLastPaymentStatus
    delete incoming.stripeLastInvoiceId
    delete incoming.stripeLastInvoiceStatus
    delete incoming.stripeDefaultPaymentMethod
    delete incoming.subscriptionTier
    delete incoming.subscriptionFeatures
    delete incoming.trialStarted
    delete incoming.trialStart
    delete incoming.trialEnd
    delete incoming.trialStartedAt
    delete incoming.isActive
    delete incoming.deleted
    delete incoming.status
    delete incoming.lastIssueNumber

    // Sanitize free-form text fields to reduce risk of storing HTML.
    if (typeof incoming.description === 'string') {
      incoming.description = sanitizeHtml(String(incoming.description), { allowedTags: [], allowedAttributes: {} }).trim()
    }
    if (typeof incoming.location === 'string') {
      incoming.location = sanitizeHtml(String(incoming.location), { allowedTags: [], allowedAttributes: {} }).trim()
    }

    // Basic caps for arrays to avoid huge payloads.
    if (incoming.tags !== undefined) {
      const arr = Array.isArray(incoming.tags) ? incoming.tags : []
      incoming.tags = arr.map(t => String(t).trim()).filter(Boolean).slice(0, 50)
    }
    if (incoming.photos !== undefined) {
      const arr = Array.isArray(incoming.photos) ? incoming.photos : []
      incoming.photos = arr.map(u => String(u).trim()).filter(Boolean).slice(0, 50)
    }
    if (incoming.documents !== undefined) {
      const arr = Array.isArray(incoming.documents) ? incoming.documents : []
      incoming.documents = arr.map(u => String(u).trim()).filter(Boolean).slice(0, 50)
    }

    if (incoming.teamRoleOptions !== undefined) {
      const arr = Array.isArray(incoming.teamRoleOptions) ? incoming.teamRoleOptions : []
      const out = []
      const seen = new Set()
      for (const r of arr) {
        const s = sanitizeHtml(String(r || ''), { allowedTags: [], allowedAttributes: {} }).trim()
        if (!s) continue
        const key = s.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(s)
        if (out.length >= 60) break
      }
      incoming.teamRoleOptions = out
    }

    const project = await Project.findByIdAndUpdate(req.params.id, incoming, { new: true, runValidators: true });
    if (!project) {
      return res.status(404).send();
    }
    res.status(200).send(await projectFor(req.user, project));
  } catch (error) {
    console.error('[projects] update error', error && (error.stack || error.message || error))
    res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to update project' });
  }
});

// Project AI configuration (every plan)
const AI_SECRET_FIELDS = '+ai.apiKey.enc +ai.apiKey.iv +ai.apiKey.tag'

async function aiSettingsForClient(project) {
  const { ai } = project
  const provider = normalizeProvider(ai && ai.provider)
  return {
    enabled: !!(ai && ai.enabled),
    provider,
    model: resolveModel(provider, ai && ai.model),
    hasKey: hasUsableKey(ai),
    included: await includedAiForClient(project),
    lastVerifiedAt: (ai && ai.lastVerifiedAt) || null,
    updatedAt: (ai && ai.updatedAt) || null,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, defaultModel: p.defaultModel })),
  }
}

function sendAiError(res, e, fallback) {
  if (e instanceof ProviderError) return res.status(e.code === 'AI_ENCRYPTION_KEY_MISSING' ? 500 : 400).send({ error: e.message, code: e.code })
  console.error('[projects] ai settings error', e && (e.stack || e.message || e))
  return res.status(500).send({ error: fallback })
}

router.get('/:id/ai', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), requireFeature('ai'), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id).select('ai subscriptionTier subscriptionFeatures stripePriceId stripeSubscriptionStatus').lean()
    if (!project) return res.status(404).send({ error: 'Project not found' })
    return res.status(200).send(await aiSettingsForClient(project))
  } catch (e) {
    return res.status(500).send({ error: 'Failed to load AI settings' })
  }
})

router.put('/:id/ai', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), requireActiveProject, requireFeature('ai'), async (req, res) => {
  try {
    const body = req.body || {}
    const project = await Project.findById(req.params.id)
    if (!project) return res.status(404).send({ error: 'Project not found' })
    if (!project.ai) project.ai = {}
    const ai = project.ai

    const oldProvider = normalizeProvider(ai.provider)
    const provider = body.provider ? parseProvider(body.provider) : oldProvider
    if (!provider) return res.status(400).send({ error: 'Unknown AI provider' })
    // A model from another provider means nothing to this one.
    const chosen = typeof body.model === 'string' ? body.model.trim() : (provider === oldProvider ? ai.model : '')
    if (String(chosen || '').length > 200) return res.status(400).send({ error: 'Model name is too long' })
    const model = resolveModel(provider, chosen)

    // Keys saved before keyProvider existed belong to the provider in use then.
    if (ai.hasKey && !ai.keyProvider) ai.keyProvider = oldProvider
    if (provider !== oldProvider || model !== ai.model) ai.lastVerifiedAt = null
    if (body.useIncluded === true && !ai.useIncluded && includedAi(project) !== 'yes') return res.status(400).send({ error: 'Included AI isn\'t available for this project.' })
    if (typeof body.useIncluded === 'boolean') ai.useIncluded = body.useIncluded
    if (typeof body.enabled === 'boolean') ai.enabled = body.enabled
    ai.provider = provider
    ai.model = model

    // apiKey is optional; an empty string clears it.
    if (Object.prototype.hasOwnProperty.call(body, 'apiKey')) {
      const key = String(body.apiKey || '').trim()
      if (key) {
        try {
          ai.apiKey = encryptString(key)
        } catch (err) {
          return res.status(500).send({ error: (err && err.message) || 'AI_ENCRYPTION_KEY is not configured', code: 'AI_ENCRYPTION_KEY_MISSING' })
        }
      } else {
        ai.apiKey = { enc: '', iv: '', tag: '' }
      }
      ai.hasKey = Boolean(key)
      ai.keyProvider = key ? provider : ''
      ai.lastVerifiedAt = null
    }

    ai.updatedAt = new Date()
    await project.save()
    return res.status(200).send(await aiSettingsForClient(project))
  } catch (e) {
    return res.status(400).send({ error: (e && e.message) || 'Failed to save AI settings' })
  }
})

// Models the project can pick from, live from the provider. The settings page
// can send a key that isn't saved yet; otherwise the saved one is used.
router.post('/:id/ai/models', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), requireActiveProject, requireFeature('ai'), rateLimit({ windowMs: 60_000, max: 30, keyPrefix: 'ai-models' }), async (req, res) => {
  try {
    const provider = parseProvider(req.body && req.body.provider)
    if (!provider) return res.status(400).send({ error: 'Unknown AI provider' })
    let apiKey = String((req.body && req.body.apiKey) || '').trim()
    // OpenRouter's list is public.
    if (!apiKey && provider !== 'openrouter') {
      const project = await Project.findById(req.params.id).select(`ai.provider ai.model ai.hasKey ai.keyProvider ${AI_SECRET_FIELDS}`).lean()
      if (!project) return res.status(404).send({ error: 'Project not found' })
      const saved = project.ai || {}
      const keyProvider = saved.keyProvider || normalizeProvider(saved.provider)
      apiKey = projectConnection({ ...saved, provider, keyProvider }).apiKey
    }
    return res.status(200).send({ models: await PROVIDERS[provider].listModels(apiKey) })
  } catch (e) {
    return sendAiError(res, e, 'Failed to load the model list')
  }
})

router.post('/:id/ai/test', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), requireActiveProject, requireFeature('ai'), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id)
      .select(`ai.enabled ai.provider ai.model ai.hasKey ai.keyProvider ai.lastVerifiedAt ai.updatedAt ${AI_SECRET_FIELDS}`)
    if (!project) return res.status(404).send({ error: 'Project not found' })
    if (!(project.ai && project.ai.enabled)) return res.status(403).send({ error: 'AI is disabled for this project' })

    await completeText({
      ...projectConnection(project.ai),
      system: ['You are a health check.'],
      messages: [{ role: 'user', content: 'Reply with: OK' }],
    })

    const lastVerifiedAt = new Date()
    await Project.updateOne({ _id: project._id }, { $set: { 'ai.lastVerifiedAt': lastVerifiedAt } })
    return res.status(200).send({ ok: true, lastVerifiedAt })
  } catch (e) {
    return sendAiError(res, e, 'AI test failed')
  }
})

// post route to add user to project (with invitation flow)
const Invitation = require('../models/invitation');
const crypto = require('crypto');
const { sendInviteEmail } = require('../utils/mailer');

router.post('/addUser', auth, requirePermission('projects.users.manage', { projectParam: 'projectId' }), requireActiveProject, async (req, res) => {
  try {
    // Basic request validation (avoid cast errors and missing required fields)
    if (!req.body || !req.body.projectId) return res.status(400).send({ error: 'projectId is required' })
    if (!mongoose.Types.ObjectId.isValid(String(req.body.projectId))) return res.status(400).send({ error: 'Invalid projectId' })
    if (!req.body.email) return res.status(400).send({ error: 'email is required' })
    const email = String(req.body.email).trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).send({ error: 'Invalid email' })
    req.body.email = email

    {
      const project = await Project.findById(req.body.projectId).select('team roleTemplates').lean()
      const templates = (project && project.roleTemplates) || []
      const templateId = req.body.roleTemplateId || req.body.templateId || req.body.roleTemplate
      const given = templates.filter((t) => String(t._id) === String(templateId) || String(t.name) === String(req.body.role))
      for (const grant of [{ role: req.body.role }, ...given.map((t) => ({ role: t.name, permissions: t.permissions || [] }))]) {
        // eslint-disable-next-line no-await-in-loop
        const problem = await grantProblem(req.user, project, grant)
        if (problem) return res.status(403).send({ error: problem })
      }
    }

    const { invite, projectName } = await inTransaction(async (session) => {
      const project = await Project.findById(req.body.projectId).session(session)
      if (!project) throw { status: 404, error: 'Project not found' }
      if (project.team.some((t) => String(t.email).toLowerCase() === email)) throw { status: 400, error: 'User is already on the project' }
      ensureTeamCapacity(project)

      const templateId = req.body.roleTemplateId || req.body.templateId || req.body.roleTemplate
      const template = (project.roleTemplates || []).find((t) => (templateId ? String(t._id) === String(templateId) : String(t.name) === String(req.body.role)))
      const role = (template && template.name) || req.body.role || 'user'
      const permissions = template && Array.isArray(template.permissions) ? template.permissions.slice() : []

      // The entry shows who was invited; it gives no access until they accept.
      const user = await User.findOne({ email }).session(session)
      project.team.push({
        ...(user ? { _id: user._id } : {}),
        firstName: user ? user.firstName : String(req.body.firstName || '').trim(),
        lastName: user ? user.lastName : String(req.body.lastName || '').trim(),
        email,
        company: (user && user.contact && user.contact.company) || req.body.company || '',
        role,
        permissions,
        status: INVITED,
      })
      await project.save({ session })

      // One open invitation per person: an older one would carry an older role.
      await Invitation.deleteMany({ projectId: project._id, email, accepted: false }).session(session)
      const created = new Invitation({
        email,
        projectId: project._id,
        inviterId: req.user._id,
        token: crypto.randomBytes(20).toString('hex'),
        ...(template ? { roleTemplateId: template._id, roleTemplateSnapshot: { name: role, permissions } } : {}),
      })
      await created.save({ session })
      return { invite: created, projectName: project.name }
    })

    // The invitation stands even if the email fails; it can be sent again.
    try { await emailInvite(invite, projectName, req.body.inviterName) } catch (mailErr) { console.error('sendInviteEmail error', mailErr) }
    return res.status(200).send({ message: 'Invitation sent', inviteId: invite._id })
  } catch (error) {
    if (error && error.status) return res.status(error.status).send({ error: error.error || error.message || 'Error' })
    console.error('addUser error', error && error.stack ? error.stack : error);
    if (process.env.NODE_ENV !== 'production') {
      const detail = error && (error.message || JSON.stringify(error))
      return res.status(400).send({ error: 'Failed to add user or create invite', details: detail })
    }
    return res.status(400).send({ error: 'Failed to add user or create invite' })
  }
});

/**
 * Accept the invitation matching `filter`. Whoever accepts must have shown that
 * the invited address is theirs: by `token`, which is only ever emailed there,
 * or earlier. Otherwise anyone could register with that address and join.
 */
async function acceptInvitation(req, res, filter, token) {
  try {
    let unproven = null
    const projectId = await inTransaction(async (session) => {
      const invite = await Invitation.findOne(filter).session(session)
      if (!invite) throw { status: 404, error: 'Invite not found' }
      const user = await User.findById(req.user._id).session(session)
      if (!user) throw { status: 404, error: 'User not found' }
      const email = String(user.email).toLowerCase()
      if (email !== String(invite.email).toLowerCase()) throw { status: 403, error: 'Invite email mismatch' }
      if (invite.accepted) throw { status: 400, error: 'Invite already accepted' }

      const project = await Project.findById(invite.projectId).session(session)
      if (!project) throw { status: 404, error: 'Project not found' }
      if (!isSubscriptionActive(project)) throw { status: 402, error: 'Project subscription inactive or payment required' }

      if (!hasProvenEmail(user)) {
        const emailed = token && await Invitation.findOne({ token, email }).session(session)
        if (!emailed) {
          unproven = { invite, projectName: project.name }
          return null
        }
        user.verifiedEmail = email
      }

      const snapshot = invite.roleTemplateSnapshot || {}
      let member = project.team.find((t) => String(t.email).toLowerCase() === email)
      if (!member) {
        ensureTeamCapacity(project)
        project.team.push({ email, permissions: Array.isArray(snapshot.permissions) ? snapshot.permissions.slice() : [] })
        member = project.team[project.team.length - 1]
      }
      // The entry's role and permissions win over the invitation's: a manager
      // may have changed them since.
      member._id = user._id
      member.firstName = user.firstName
      member.lastName = user.lastName
      member.company = (user.contact && user.contact.company) || member.company || ''
      member.role = member.role || snapshot.name || 'user'
      member.status = 'active'
      await project.save({ session })

      if (!(user.projects || []).some((p) => String(p && (p._id || p)) === String(project._id))) {
        user.projects.push({ _id: project._id, role: 'user', default: false })
      }
      await user.save({ session })

      invite.accepted = true
      await invite.save({ session })
      return project._id
    })

    if (unproven) {
      try {
        await emailInvite(unproven.invite, unproven.projectName)
      } catch (mailErr) {
        console.error('accept-invite email error', mailErr)
        return res.status(502).send({ error: "We need to confirm your email address, but couldn't send the email. Please try again later." })
      }
      return res.status(403).send({
        error: `To confirm this address is yours, we've emailed a link to ${unproven.invite.email}. Open it to join the project.`,
        code: 'EMAIL_CONFIRMATION_SENT',
      })
    }
    return res.status(200).send({ message: 'Invite accepted', projectId })
  } catch (err) {
    if (err && err.status) return res.status(err.status).send({ error: err.error || err.message })
    console.error('accept-invite error', err)
    return res.status(400).send({ error: 'Failed to accept invite' })
  }
}

// Each try can send an email
const acceptLimiter = rateLimit({ windowMs: 10 * 60_000, max: 10, keyPrefix: 'invite-accept', keyFn: (req) => String(req.user._id) })

// Accept with the token from the invitation email
router.post('/accept-invite', auth, acceptLimiter, async (req, res) => {
  const token = normalizeInviteToken(req.body && req.body.token)
  // Treat malformed/unknown tokens as "not found" to avoid leaking validation details.
  if (!token) return res.status(404).send({ error: 'Invite not found' })
  return acceptInvitation(req, res, { token }, token)
})

// Accept one from the list in the app. `token` is sent along when the person
// came through an invitation email.
router.post('/invitations/:id/accept', auth, acceptLimiter, requireObjectIdParam('id'), async (req, res) => (
  acceptInvitation(req, res, { _id: req.params.id }, normalizeInviteToken(req.body && req.body.token))
))

// List invites for a project
router.get('/:id/invites', auth, requireObjectIdParam('id'), requirePermission('projects.users.manage', { projectParam: 'id' }), async (req, res) => {
  try {
    const invites = await Invitation.find({ projectId: req.params.id }).select('-token').lean();
    return res.status(200).send(invites);
  } catch (err) {
    console.error('list-invites error', err);
    return res.status(500).send({ error: 'Failed to list invites' });
  }
});

// Resend an invitation email
router.post('/:id/resend-invite', auth, requireObjectIdParam('id'), requirePermission('projects.users.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const { inviteId } = req.body;
    if (!inviteId) return res.status(400).send({ error: 'inviteId is required' });
    if (!mongoose.Types.ObjectId.isValid(String(inviteId))) return res.status(400).send({ error: 'Invalid inviteId' })
    const invite = await Invitation.findById(inviteId);
    if (!invite) return res.status(404).send({ error: 'Invite not found' });
    if (String(invite.projectId) !== String(req.params.id)) return res.status(400).send({ error: 'Invite does not belong to project' });

    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    if (invite.accepted) return res.status(400).send({ error: 'Invite already accepted' });
    try {
      await emailInvite(invite, project.name);
    } catch (mailErr) {
      console.error('resendInvite email error', mailErr);
      return res.status(500).send({ error: 'Failed to send invite email' });
    }

    // update createdAt to now
    invite.createdAt = new Date();
    await invite.save();

    return res.status(200).send({ message: 'Invitation resent' });
  } catch (err) {
    console.error('resend-invite error', err);
    return res.status(500).send({ error: 'Failed to resend invite' });
  }
});

// Remove a team member from a project (admin/globaladmin only).
// This is atomic on the server (best-effort):
// - removes the member from project.team
// - removes the project entry from user.projects (if the user exists)
// - cleans up any pending invitations for that email (if any)
router.delete('/:id/team/:memberId', auth, requireObjectIdParam('id'), requirePermission('projects.users.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const projectId = String(req.params.id || '').trim()
    const rawMember = req.params.memberId ? decodeURIComponent(String(req.params.memberId)) : ''
    const memberKey = String(rawMember || '').trim()
    if (!memberKey) return res.status(400).send({ error: 'memberId is required' })

    const project = await Project.findById(projectId)
    if (!project) return res.status(404).send({ error: 'Project not found' })

    const isEmail = memberKey.includes('@')
    const memberId = (!isEmail && mongoose.Types.ObjectId.isValid(memberKey)) ? String(memberKey) : ''
    const memberEmail = isEmail ? String(memberKey).trim().toLowerCase() : ''

    const team = Array.isArray(project.team) ? project.team : []
    const member = team.find((t) => {
      if (!t) return false
      const tid = t._id ? String(t._id) : (t.id ? String(t.id) : '')
      const temail = t.email ? String(t.email).trim().toLowerCase() : ''
      if (memberId && tid && tid === memberId) return true
      if (memberEmail && temail && temail === memberEmail) return true
      return false
    })
    if (!member) return res.status(404).send({ error: 'Member not found on project' })

    // Prevent removing the last admin
    const role = String(member.role || '').toLowerCase()
    const isAdminRole = (role === 'admin' || role === 'globaladmin' || role === 'superadmin')
    if (isFullAccessRole(role) && await grantProblem(req.user, project, { role })) {
      return res.status(403).send({ error: 'Only a project admin or CxA can remove an admin or CxA' })
    }
    if (isAdminRole) {
      const adminCount = team.reduce((acc, t) => {
        const r = String((t && t.role) || '').toLowerCase()
        return acc + ((r === 'admin' || r === 'globaladmin' || r === 'superadmin') ? 1 : 0)
      }, 0)
      if (adminCount <= 1) {
        return res.status(400).send({ error: 'Cannot remove the last admin from a project' })
      }
    }

    const removedId = member._id ? String(member._id) : null
    const removedEmail = String(member.email || memberEmail || '').trim().toLowerCase()

    project.team = team.filter((t) => {
      if (!t) return false
      const tid = t._id ? String(t._id) : (t.id ? String(t.id) : '')
      const temail = t.email ? String(t.email).trim().toLowerCase() : ''
      if (removedId && tid && tid === removedId) return false
      if (removedEmail && temail && temail === removedEmail) return false
      return true
    })
    project.updatedAt = new Date()
    await project.save()

    // Best-effort cleanup: remove project membership from user.projects if user exists
    try {
      let user = null
      if (removedId && mongoose.Types.ObjectId.isValid(removedId)) {
        user = await User.findById(removedId)
      }
      if (!user && removedEmail) {
        user = await User.findOne({ email: removedEmail })
      }
      if (user) {
        const before = Array.isArray(user.projects) ? user.projects.slice() : []
        const after = before.filter((p) => {
          const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id) || '')).trim()
          return pid !== String(projectId)
        })
        user.projects = after

        // Ensure user still has a default if they have any projects left
        try {
          const hasDefault = Array.isArray(user.projects) && user.projects.some((p) => p && typeof p === 'object' && p.default === true)
          if (Array.isArray(user.projects) && user.projects.length > 0 && !hasDefault) {
            const first = user.projects.find((p) => p && typeof p === 'object')
            if (first) first.default = true
          }
        } catch (e) { /* ignore */ }

        await user.save()
      }
    } catch (e) {
      console.warn('[projects.removeMember] failed to update user.projects', e && e.message ? e.message : e)
    }

    // Best-effort cleanup: delete any pending invites for this email on this project
    try {
      if (removedEmail) {
        await Invitation.deleteMany({ projectId: project._id, email: removedEmail, accepted: false })
      }
    } catch (e) {
      console.warn('[projects.removeMember] failed to delete pending invites', e && e.message ? e.message : e)
    }

    return res.status(200).send({ ok: true, projectId, removed: { id: removedId, email: removedEmail || null } })
  } catch (err) {
    console.error('remove project member error', err)
    return res.status(500).send({ error: 'Failed to remove member' })
  }
})

// Decline (delete) an invitation by ID for the logged-in user
// Allows the invitee to remove an invite they do not want to accept.
router.delete('/invitations/:id', auth, requireObjectIdParam('id'), async (req, res) => {
  try {
    const inviteId = req.params.id
    const invite = await Invitation.findById(inviteId)
    if (!invite) return res.status(404).send({ error: 'Invite not found' })
    const me = await User.findById(req.user && (req.user._id || req.user.id)).lean()
    if (!me) return res.status(404).send({ error: 'User not found' })
    // Security: only the invitee (email match) can decline their invite
    if (String(me.email).toLowerCase() !== String(invite.email).toLowerCase()) {
      return res.status(403).send({ error: 'Not authorized to decline this invite' })
    }
    await Invitation.deleteOne({ _id: invite._id })
    // Also remove any lightweight invited team entry on the project (best-effort).
    try {
      await Project.updateOne({ _id: invite.projectId }, { $pull: { team: { email: String(invite.email).trim().toLowerCase(), status: 'invited' } } });
    } catch (pullErr) {
      console.error('failed to remove invited team entry on decline', pullErr);
    }
    return res.status(200).send({ message: 'Invitation declined' })
  } catch (err) {
    console.error('decline-invite error', err)
    return res.status(500).send({ error: 'Failed to decline invite' })
  }
})

// Set a project as default for a user
router.post('/:id/set-default', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    const projectId = req.params.id;
    const userId = String(req.user && (req.user._id || req.user.id) || '')
    if (!userId) return res.status(400).send({ error: 'userId is required' });

    const user = await User.findById(userId);
    if (!user) return res.status(404).send({ error: 'User not found' });

    // Ensure user.projects entries that reference this projectId are updated
    const oldProjects = (user.projects || [])
    user.projects = oldProjects.map((p) => {
      const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id)))
      const isDefault = (pid === String(projectId))
      const role = (typeof p === 'object' && p && p.role) ? p.role : 'user'
      return { _id: pid, role, default: isDefault }
    })

    await user.save();

    // sanitize user object before returning
    const userObj = user.toObject ? user.toObject() : JSON.parse(JSON.stringify(user));
    if (userObj.password) delete userObj.password;
    // avoid returning internal fields
    if (userObj.__v) delete userObj.__v;

    // Hydrate user.projects with live project data so UI has names immediately
    try {
      const projIds = Array.isArray(userObj.projects)
        ? userObj.projects.map((p) => String(typeof p === 'string' ? p : (p && (p._id || p.id)))).filter(Boolean)
        : []
      if (projIds.length) {
        const unique = Array.from(new Set(projIds))
        const found = await Project.find({ _id: { $in: unique } }).lean()
        const map = {}
        for (const pr of found) map[String(pr._id)] = pr
        userObj.projects = userObj.projects.map((p) => {
          const pid = String(typeof p === 'string' ? p : (p && (p._id || p.id)))
          const role = (typeof p === 'object' && p && p.role) ? p.role : 'user'
          const isDefault = Boolean(typeof p === 'object' && p && p.default)
          const pr = map[pid] || null
          return {
            _id: pid,
            name: pr ? pr.name : undefined,
            client: pr ? pr.client : undefined,
            location: pr ? pr.location : undefined,
            project_type: pr ? pr.project_type : undefined,
            status: pr ? pr.status : undefined,
            description: pr ? pr.description : undefined,
            role,
            default: isDefault,
          }
        })
      }
    } catch (e) {
      // fallback: leave minimal shape
    }

    return res.status(200).send({ user: userObj });
  } catch (error) {
    console.error('[projects] change-plan error', error && (error.stack || error.message || error))
    return res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to change plan' });
  }
});

// Change plan (update the price on the existing Stripe subscription item)
// Preserves trial_end when subscription is in trialing state, so trial does not reset.
// const { auth } = require('../middleware/auth');
router.post('/:id/change-plan', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    const projectId = req.params.id;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const { priceId, proration_behavior } = req.body || {};
    if (!priceId) return res.status(400).json({ error: 'priceId is required' });
    if (!isStripeIdLike(priceId, 'price_')) return res.status(400).json({ error: 'Invalid priceId' });
    const prorationBehavior = validateProrationBehavior(proration_behavior);
    if (proration_behavior && !prorationBehavior) return res.status(400).json({ error: 'Invalid proration_behavior' });

    if (!project.stripeSubscriptionId) return res.status(400).json({ error: 'Project does not have an active subscription' });

    // Retrieve subscription
    const sub = await stripe.subscriptions.retrieve(String(project.stripeSubscriptionId));
    const currentItem = sub.items && sub.items.data && sub.items.data[0];
    if (!currentItem) return res.status(400).json({ error: 'Subscription has no items to update' });

    const updateParams = {
      items: [{ id: currentItem.id, price: priceId }],
      // Default to Stripe's prorations unless explicitly disabled by client
      proration_behavior: prorationBehavior || 'create_prorations',
    };
    // If still in trial, explicitly preserve the original trial_end so it cannot be extended/reset
    if (sub.status === 'trialing' && sub.trial_end) {
      updateParams.trial_end = sub.trial_end;
    }

    const updated = await stripe.subscriptions.update(sub.id, updateParams);

    // Mirror to DB (do not extend trialEnd – keep existing or the earlier of the two)
    let nextTrialEnd = project.trialEnd || null;
    const incomingTrialEnd = updated.trial_end ? new Date(updated.trial_end * 1000) : null;
    if (incomingTrialEnd) {
      nextTrialEnd = nextTrialEnd ? new Date(Math.min(nextTrialEnd.getTime(), incomingTrialEnd.getTime())) : incomingTrialEnd;
    }

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionId: updated.id,
      stripePriceId: priceId,
      stripeSubscriptionStatus: updated.status,
      stripeCurrentPeriodEnd: updated.current_period_end ? new Date(updated.current_period_end * 1000) : null,
      isActive: ['active', 'trialing', 'past_due'].includes(updated.status),
      trialEnd: nextTrialEnd || project.trialEnd || null,
      trialStarted: project.trialStarted || Boolean(updated.trial_end),
    });

    return res.json({ ok: true, status: updated.status, priceId });
  } catch (err) {
    console.error('change-plan error', err && err.message ? err.message : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to change plan' });
  }
});

// Delete a project by ID (only project admin or globaladmin allowed)
// Delete a project by ID (require RBAC permission and also ensure project admin/globaladmin)
router.delete('/:id', auth, requireObjectIdParam('id'), requirePermission('projects.delete', { projectParam: 'id' }), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) {
      return res.status(404).send({ error: 'Project not found' });
    }

    const userRoles = Array.isArray(req.user && req.user.roles) ? req.user.roles : [];

    // If not a globaladmin, ensure the user is a project admin
    if (!userRoles.includes('globaladmin')) {
      const team = Array.isArray(project.team) ? project.team : [];
      const member = team.find((t) => userMatchesTeamMember(t, req.user));

      if (!member || !(member.role === 'admin' || member.role === 'globaladmin')) {
        return res.status(403).send({ error: 'Not authorized to delete this project' });
      }
    }

    const deleted = await Project.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).send({ error: 'Project not found' });

    // Cascade: remove every project-scoped document so the rest of the app
    // never reads orphaned IDs. Best-effort — partial cleanup is preferable
    // to leaving orphans behind, and the helper logs per-model failures.
    try {
      const cascade = await cascadeProject(deleted._id);
      if (cascade && cascade.counts) {
        console.info('[projects.delete] cascade counts', { projectId: String(deleted._id), counts: cascade.counts });
      }
    } catch (cascadeErr) {
      console.warn('[projects.delete] cascade failed', cascadeErr && cascadeErr.message ? cascadeErr.message : cascadeErr);
    }

    // Remove the deleted project from every user's `projects` list (best-effort).
    // This prevents stale membership entries from lingering after project deletion.
    try {
      const projectId = String(req.params.id);
      const pidObj = mongoose.Types.ObjectId.isValid(projectId) ? new mongoose.Types.ObjectId(projectId) : null;

      // Track users whose default project was deleted so we can promote a new default.
      const defaultUsers = pidObj
        ? await User.find({ projects: { $elemMatch: { _id: pidObj, default: true } } }).select('_id').lean()
        : [];

      if (pidObj) {
        await User.updateMany({ 'projects._id': pidObj }, { $pull: { projects: { _id: pidObj } } });
      }
      // Legacy shapes (array of ids) — keep for safety. Use the raw collection to avoid schema casting.
      try {
        if (pidObj) await User.collection.updateMany({ projects: pidObj }, { $pull: { projects: pidObj } });
        await User.collection.updateMany({ projects: projectId }, { $pull: { projects: projectId } });
      } catch (e) { /* ignore legacy cleanup errors */ }

      // Ensure affected users still have a default project if they have any remaining.
      for (const u of (defaultUsers || [])) {
        // eslint-disable-next-line no-await-in-loop
        const doc = await User.findById(u._id);
        if (!doc || !Array.isArray(doc.projects) || doc.projects.length === 0) continue;
        const hasDefault = doc.projects.some((p) => p && typeof p === 'object' && p.default === true);
        if (hasDefault) continue;
        // Clear any stray defaults then set the first remaining entry as default.
        for (const p of doc.projects) {
          if (p && typeof p === 'object') p.default = false;
        }
        const first = doc.projects.find((p) => p && typeof p === 'object');
        if (first) first.default = true;
        // eslint-disable-next-line no-await-in-loop
        await doc.save();
      }
    } catch (cleanupErr) {
      console.warn('[projects.delete] failed to remove project from users', cleanupErr && cleanupErr.message ? cleanupErr.message : cleanupErr);
    }

    return res.status(200).send(deleted);
  } catch (error) {
    console.error('delete project error', error);
    return res.status(500).send({ error: 'Failed to delete project' });
  }
});

// Archive a project (soft delete) with a retention window. Project-scoped data is preserved for restore.
// POST /api/projects/:id/archive
router.post('/:id/archive', auth, requireObjectIdParam('id'), requirePermission('projects.delete', { projectParam: 'id' }), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    const userId = req.user && (req.user._id || req.user.id);
    const userRoles = Array.isArray(req.user && req.user.roles) ? req.user.roles : [];

    // If not a globaladmin, ensure the user is a project admin
    if (!userRoles.includes('globaladmin')) {
      const team = Array.isArray(project.team) ? project.team : [];
      const member = team.find((t) => userMatchesTeamMember(t, req.user));

      if (!member || !(member.role === 'admin' || member.role === 'globaladmin')) {
        return res.status(403).send({ error: 'Not authorized to archive this project' });
      }
    }

    const now = new Date()
    const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000
    project.status = 'Archived'
    project.isActive = false
    if (!project.archivedAt) project.archivedAt = now
    project.archivedBy = userId || project.archivedBy || null
    project.purgeAt = new Date(now.getTime() + NINETY_DAYS_MS)
    // Enforce "no trial on restore": mark the trial as used/consumed so checkout can't grant a trial later.
    try {
      project.trialStarted = true
    } catch (e) { /* ignore */ }

    // Best-effort: cancel subscription at period end to avoid future charges while archived.
    // (If Stripe isn't configured or project isn't linked, this is a no-op.)
    try {
      if (stripe && project.stripeSubscriptionId) {
        const sub = await stripe.subscriptions.update(String(project.stripeSubscriptionId), { cancel_at_period_end: true })
        project.stripeSubscriptionStatus = sub && sub.status ? sub.status : project.stripeSubscriptionStatus
        project.stripeCancelAtPeriodEnd = true
        project.stripeCurrentPeriodEnd = sub && sub.current_period_end ? new Date(sub.current_period_end * 1000) : project.stripeCurrentPeriodEnd
      }
    } catch (e) {
      console.warn('[projects.archive] stripe cancel_at_period_end failed', e && e.message ? e.message : e)
    }

    await project.save()
    return res.status(200).send(await projectFor(req.user, project))
  } catch (error) {
    console.error('archive project error', error);
    return res.status(500).send({ error: 'Failed to archive project' });
  }
});

// Restore an archived project. Requires an active paid subscription (no trial).
// POST /api/projects/:id/restore
router.post('/:id/restore', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    if (String(project.status || '').toLowerCase() !== 'archived' && project.deleted !== true) {
      return res.status(400).send({ error: 'Project is not archived' })
    }

    // Require an active paid subscription (no trial). Treat past_due as active for grace period.
    const subStatus = String(project.stripeSubscriptionStatus || '').toLowerCase()
    let hasPaidSubscription = Boolean(project.stripeSubscriptionId) && ['active', 'past_due'].includes(subStatus)

    // Webhook lag: a user may have just paid (restore-through-checkout) but the
    // subscription webhook hasn't landed yet, so our local stripe fields look
    // stale. Reconcile live against Stripe before deciding we need checkout.
    if (!hasPaidSubscription) {
      try {
        const live = await findLiveActiveSubscription(project, req.user)
        if (live) {
          delete live._priceId
          Object.assign(project, live)
          hasPaidSubscription = true
        }
      } catch (e) {
        console.warn('[projects.restore] live subscription reconcile failed', e && e.message ? e.message : e)
      }
    }

    if (!hasPaidSubscription) {
      // No active subscription — route the user through checkout. On return the
      // SPA re-calls this endpoint (intent=restore), which then un-archives.
      let checkoutUrl = null
      try {
        if (restoreStripe && canManageBilling(req.user, project)) {
          checkoutUrl = await buildRestoreCheckoutUrl(project, req.user, {})
        }
      } catch (e) {
        console.warn('[projects.restore] failed to build checkout url', e && e.message ? e.message : e)
      }
      return res.status(402).send({
        error: 'Subscription required to restore project (no trial)',
        code: 'SUBSCRIPTION_REQUIRED',
        subscriptionStatus: project.stripeSubscriptionStatus || null,
        hasStripe: Boolean(restoreStripe),
        checkoutUrl,
      })
    }

    const now = new Date()
    project.status = 'Active'
    project.deleted = false
    project.isActive = true
    project.purgeAt = null
    project.restoredAt = now
    project.restoredBy = req.user && (req.user._id || req.user.id) || null
    await project.save()

    return res.status(200).send(await projectFor(req.user, project))
  } catch (error) {
    console.error('restore project error', error);
    return res.status(500).send({ error: 'Failed to restore project' });
  }
});

// Set a project's operational status (Active/Inactive) from the Project Settings Info tab.
// PATCH /api/projects/:id/status
//
// Deliberately NOT behind requireActiveProject: this is an operational lifecycle label
// (the one shown in the projects list), independent of billing/subscription. A CxA must be
// able to flip a project back to Active even when the Stripe gate (isActive) is off, so we
// leave isActive/Stripe fields untouched here. Archived/Deleted keep their dedicated
// archive/restore flows (purge scheduling, subscription handling) and are rejected below.
router.patch('/:id/status', auth, requireObjectIdParam('id'), requirePermission('projects.update', { projectParam: 'id' }), async (req, res) => {
  try {
    const allowed = ['Active', 'Inactive']
    const next = allowed.find(s => s.toLowerCase() === String((req.body && req.body.status) || '').trim().toLowerCase())
    if (!next) {
      return res.status(400).send({ error: "status must be 'Active' or 'Inactive'" })
    }

    const project = await Project.findById(req.params.id)
    if (!project) return res.status(404).send({ error: 'Project not found' })

    // Archived/Deleted lifecycle is owned by the archive/restore endpoints; don't let this
    // generic toggle resurrect a project and bypass purge/subscription bookkeeping.
    const current = String(project.status || '').toLowerCase()
    if (project.deleted === true || current === 'archived' || current === 'deleted') {
      return res.status(409).send({ error: 'Use the archive/restore actions to change an archived or deleted project' })
    }

    project.status = next
    await project.save()
    return res.status(200).send(await projectFor(req.user, project))
  } catch (error) {
    console.error('[projects] set status error', error && (error.stack || error.message || error))
    return res.status(400).send({ error: error && error.message ? String(error.message) : 'Failed to update status' })
  }
})

// Project logs: append and read
// GET /api/projects/:id/logs?page=1&limit=50&type=section_created
router.get('/:id/logs', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    const id = req.params.id
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 50))
    const page = Math.max(1, Number(req.query.page) || 1)
    const type = req.query.type ? String(req.query.type) : null
    const project = await Project.findById(id).select('logs team users').lean()
    if (!project) return res.status(404).send({ error: 'Project not found' })
    if (!isProjectMember(project, req.user)) return res.status(403).send({ error: 'Forbidden' })
    const logs = await visibleProjectLogs(newestFirst(project.logs, { type }), req.user, project)
    const total = logs.length
    const totalPages = Math.max(1, Math.ceil(total / limit))
    const start = (page - 1) * limit
    const items = logs.slice(start, start + limit)
    return res.status(200).send({ items, total, page, limit, totalPages })
  } catch (err) {
    console.error('get project logs error', err)
    return res.status(500).send({ error: 'Failed to load logs' })
  }
})

// POST /api/projects/:id/logs -> append one log event
router.post('/:id/logs', auth, requireObjectIdParam('id'), requireProjectMember, requireActiveProject, async (req, res) => {
  try {
    const id = req.params.id
    const project = await Project.findById(id).select('team').lean()
    if (!project) return res.status(404).send({ error: 'Project not found' })
    if (!isProjectMember(project, req.user)) return res.status(403).send({ error: 'Forbidden' })
    const event = normalizeLogEvent(req.body, { user: personName(req.user) })
    if (!event) return res.status(400).send({ error: 'type is required' })
    // The checklist and test panels name the kind of record here.
    const about = req.body && req.body.scope && req.body.scope.entity
    if (!event.entity && typeof about === 'string') event.entity = about.slice(0, 40)
    if (isServerProjectEntry(event)) return res.status(201).send({ ok: true })
    // Cap total size to last 5000 entries
    const updated = await Project.findByIdAndUpdate(
      id,
      { $push: { logs: { $each: [event], $slice: -5000 } }, $set: { updatedAt: new Date() } },
      { new: true, projection: { _id: 1 } }
    )
    if (!updated) return res.status(404).send({ error: 'Project not found' })
    return res.status(201).send({ ok: true })
  } catch (err) {
    console.error('append project log error', err)
    return res.status(500).send({ error: 'Failed to append log' })
  }
})

// Allow an authenticated user to leave a project. This is atomic on the server:
// - removes the user from the project's team
// - removes the project reference from the user's projects array
// - prevents the last admin from leaving (requires ownership transfer or project delete)
router.post('/:id/leave', auth, requireObjectIdParam('id'), async (req, res) => {
  try {
    const projectId = req.params.id;
    const userId = (req.user && (req.user._id || req.user.id));
    if (!userId) return res.status(401).send({ error: 'Please authenticate.' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    // Find the team member entry for this user
    const member = project.team.find((t) => userMatchesTeamMember(t, req.user));
    if (!member) return res.status(400).send({ error: 'You are not a member of this project' });

    // If member is an admin, ensure they're not the last admin
    const adminCount = project.team.reduce((acc, t) => acc + (t.role === 'admin' ? 1 : 0), 0);
    if (member.role === 'admin' && adminCount <= 1) {
      return res.status(400).send({ error: 'Cannot leave project as the last admin. Transfer admin role or delete the project first.' });
    }

    // Remove member from project.team
    project.team = project.team.filter((t) => !userMatchesTeamMember(t, req.user));
    await project.save();

    // Remove project reference from user.projects
    const user = await User.findById(userId);
    if (user) {
      user.projects = (user.projects || []).filter((p) => String(typeof p === 'string' ? p : (p && (p._id || p.id))) !== String(projectId));
      await user.save();
    }

    return res.status(200).send({ message: 'Left project successfully', projectId });
  } catch (err) {
    console.error('leave-project error', err);
    return res.status(500).send({ error: 'Failed to leave project' });
  }
});

// -------------------------
// Project role template management (Phase A)
// - GET  /api/projects/:id/roles        -> list project role templates (project members)
// - POST /api/projects/:id/roles        -> create a project-scoped role template (project admin/globaladmin)
// - PUT  /api/projects/:id/roles/:roleId -> update a template (project admin/globaladmin)
// - DELETE /api/projects/:id/roles/:roleId -> delete a template (project admin/globaladmin)
// -------------------------

// List project role templates: visible to project members (or globaladmin)
router.get('/:id/roles', auth, requireObjectIdParam('id'), async (req, res) => {
  try {
    const project = await Project.findById(req.params.id).lean();
    if (!project) return res.status(404).send({ error: 'Project not found' });

    // allow globaladmin to view
    const userGlobalRole = String(req.user && req.user.role || '').trim();
    if (userGlobalRole === 'globaladmin') return res.status(200).send({ roleTemplates: project.roleTemplates || [] });

    // ensure user is a project member
    const member = isProjectMember(project, req.user);
    if (!member) return res.status(403).send({ error: 'Forbidden' });

    return res.status(200).send({ roleTemplates: project.roleTemplates || [] });
  } catch (err) {
    console.error('list project role templates error', err);
    return res.status(500).send({ error: 'Failed to list role templates' });
  }
});

// Create a project role template - restricted to project admins or globaladmin via requirePermission
router.post('/:id/roles', auth, requireObjectIdParam('id'), requirePermission('projects.roles.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    const { name, description, permissions } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).send({ error: 'name is required' });
    const problem = await grantProblem(req.user, project, { role: name, permissions: Array.isArray(permissions) ? permissions : [] })
    if (problem) return res.status(403).send({ error: problem })

    const tpl = {
      name: String(name).trim(),
      description: description ? String(description) : '',
      permissions: Array.isArray(permissions) ? permissions.map(String) : [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    project.roleTemplates = project.roleTemplates || [];
    project.roleTemplates.push(tpl);
    await project.save();

    // return the newly created template (last item)
    const created = project.roleTemplates[project.roleTemplates.length - 1];
    return res.status(201).send({ roleTemplate: created });
  } catch (err) {
    console.error('create project role template error', err);
    return res.status(500).send({ error: 'Failed to create role template' });
  }
});

// Update a project role template
router.put('/:id/roles/:roleId', auth, requireObjectIdParam('id'), requireObjectIdParam('roleId'), requirePermission('projects.roles.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });
    const roleId = req.params.roleId;
    if (!roleId) return res.status(400).send({ error: 'roleId is required' });

    const idx = project.roleTemplates ? project.roleTemplates.findIndex((r) => String(r._id) === String(roleId)) : -1;
    if (idx === -1) return res.status(404).send({ error: 'Role template not found' });

    const { name, description, permissions } = req.body || {};
    const before = project.roleTemplates[idx]
    const added = (Array.isArray(permissions) ? permissions : []).filter((perm) => !(before.permissions || []).includes(String(perm)))
    const problem = await grantProblem(req.user, project, { role: isFullAccessRole(before.name) ? before.name : name, permissions: added })
    if (problem) return res.status(403).send({ error: problem })
    // The role's own changes reach everyone on it; permissions someone was given
    // or refused individually stay as they are.
    const roleName = String(before.name).trim().toLowerCase()
    const removed = Array.isArray(permissions) ? (before.permissions || []).filter((perm) => !permissions.map(String).includes(perm)) : []
    const members = []
    for (const member of (added.length || removed.length) ? project.team : []) {
      if (String(member.role || '').trim().toLowerCase() !== roleName) continue
      const own = [...(member.permissions || [])]
      const next = [...new Set([...own.filter((perm) => !removed.includes(perm)), ...added.map(String)])]
      if (next.length === own.length && next.every((perm) => own.includes(perm))) continue
      member.permissions = next
      member.updatedAt = new Date()
      members.push({ _id: member._id, email: member.email, permissions: next })
    }
    if (typeof name !== 'undefined') project.roleTemplates[idx].name = String(name || project.roleTemplates[idx].name).trim();
    if (typeof description !== 'undefined') project.roleTemplates[idx].description = description ? String(description) : '';
    if (typeof permissions !== 'undefined') project.roleTemplates[idx].permissions = Array.isArray(permissions) ? permissions.map(String) : [];
    project.roleTemplates[idx].updatedAt = new Date();

    await project.save();
    return res.status(200).send({ roleTemplate: project.roleTemplates[idx], members });
  } catch (err) {
    console.error('update project role template error', err);
    return res.status(500).send({ error: 'Failed to update role template' });
  }
});

// Delete a project role template
router.delete('/:id/roles/:roleId', auth, requireObjectIdParam('id'), requireObjectIdParam('roleId'), requirePermission('projects.roles.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });
    const roleId = req.params.roleId;
    if (!roleId) return res.status(400).send({ error: 'roleId is required' });

    const before = Array.isArray(project.roleTemplates) ? project.roleTemplates.length : 0;
    project.roleTemplates = (project.roleTemplates || []).filter((r) => String(r._id) !== String(roleId));
    const after = project.roleTemplates.length;
    if (after === before) return res.status(404).send({ error: 'Role template not found' });

    await project.save();
    return res.status(200).send({ ok: true });
  } catch (err) {
    console.error('delete project role template error', err);
    return res.status(500).send({ error: 'Failed to delete role template' });
  }
});

// Update a team member's explicit permissions (project admins or globaladmin)
router.put('/:id/team/:memberId/permissions', auth, requireObjectIdParam('id'), requireObjectIdParam('memberId'), requirePermission('projects.users.manage', { projectParam: 'id' }), requireActiveProject, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).send({ error: 'Project not found' });

    const memberId = req.params.memberId;
    if (!memberId) return res.status(400).send({ error: 'memberId is required' });

    const idx = (project.team || []).findIndex((t) => String(t._id) === String(memberId) || String((t.email || '')).toLowerCase() === String(memberId).toLowerCase());
    if (idx === -1) return res.status(404).send({ error: 'Team member not found' });

    const incoming = req.body && Array.isArray(req.body.permissions) ? req.body.permissions.map(String) : null;
    if (incoming === null) return res.status(400).send({ error: 'permissions array is required' });

    // Optionally update role if provided (allow permissions modal to change role via template)
    const newRole = req.body && req.body.role ? String(req.body.role).trim() : null;

    const current = project.team[idx]
    const added = incoming.filter((perm) => !(current.permissions || []).includes(perm))
    const problem = await grantProblem(req.user, project, { role: isFullAccessRole(current.role) ? current.role : newRole, permissions: added })
    if (problem) return res.status(403).send({ error: problem })

    project.team[idx].permissions = incoming;
    if (newRole) project.team[idx].role = newRole;
    project.team[idx].updatedAt = new Date();
    await project.save();

    return res.status(200).send({ member: project.team[idx] });
  } catch (err) {
    console.error('update member permissions error', err);
    return res.status(500).send({ error: 'Failed to update member permissions' });
  }
});

// ---- Offline checkout (advisory lock + grant) — Phase 1, decision D1 --------

function offlineCheckoutStatus(project) {
  const c = (project && project.offlineCheckout) || {}
  const active = !!(c.userId && c.expiresAt && new Date(c.expiresAt).getTime() > Date.now())
  if (!active) return { checkedOut: false }
  return {
    checkedOut: true,
    userId: String(c.userId),
    deviceId: c.deviceId || null,
    checkedOutAt: c.checkedOutAt || null,
    expiresAt: c.expiresAt || null,
  }
}

// Read the current checkout/lock status.
router.get('/:id/checkout', auth, requireObjectIdParam('id'), requireProjectMember, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id).select('offlineCheckout').lean()
    if (!project) return res.status(404).send({ error: 'Project not found' })
    return res.send(offlineCheckoutStatus(project))
  } catch (e) {
    console.error('[projects.checkout-status] error', e && (e.stack || e.message || e))
    return res.status(500).send({ error: 'Failed to read checkout status' })
  }
})

// Check a project out for offline use: reserve the advisory lock and issue an
// offline grant. The same user may re-check-out (e.g. a new device), which
// supersedes the prior grant; a different user is rejected with 409.
router.post('/:id/checkout', auth, requireObjectIdParam('id'), requireNotDisabled('offline_sync'), requireProjectMember, async (req, res) => {
  try {
    const deviceId = String((req.body && req.body.deviceId) || '').trim()
    if (!deviceId) return res.status(400).send({ error: 'deviceId is required', code: 'DEVICE_ID_REQUIRED' })

    const project = await Project.findById(req.params.id)
    if (!project) return res.status(404).send({ error: 'Project not found' })

    const userId = String(req.user._id)
    const now = Date.now()
    const existing = project.offlineCheckout || {}
    const heldByOther = existing.userId
      && String(existing.userId) !== userId
      && existing.expiresAt && new Date(existing.expiresAt).getTime() > now
    if (heldByOther) {
      return res.status(409).send({
        error: 'Project is checked out by another user',
        code: 'PROJECT_CHECKED_OUT',
        checkedOutBy: String(existing.userId),
        checkedOutAt: existing.checkedOutAt,
        expiresAt: existing.expiresAt,
      })
    }

    const grantId = crypto.randomBytes(16).toString('hex')
    const expiresAt = new Date(now + OFFLINE_GRANT_TTL_DAYS * 24 * 60 * 60 * 1000)
    project.offlineCheckout = { userId: req.user._id, deviceId, grantId, checkedOutAt: new Date(now), expiresAt }
    await project.save()

    const grant = signOfflineGrant({
      userId,
      projectId: String(project._id),
      deviceId,
      grantId,
      tokenVersion: req.user.tokenVersion || 0,
    })
    return res.status(200).send({ grant, expiresAt, deviceId, projectId: String(project._id) })
  } catch (e) {
    console.error('[projects.checkout] error', e && (e.stack || e.message || e))
    return res.status(500).send({ error: 'Checkout failed' })
  }
})

// Release the lock (and revoke the grant) on check-in. Only the holder or a
// global admin may release.
router.post('/:id/checkin', auth, requireObjectIdParam('id'), requireNotDisabled('offline_sync'), requireProjectMember, async (req, res) => {
  try {
    const project = await Project.findById(req.params.id)
    if (!project) return res.status(404).send({ error: 'Project not found' })

    const existing = project.offlineCheckout || {}
    const userId = String(req.user._id)
    const isHolder = existing.userId && String(existing.userId) === userId
    if (existing.userId && !isHolder && !isGlobalAdmin(req.user)) {
      return res.status(409).send({
        error: 'Checkout is held by another user',
        code: 'NOT_CHECKOUT_HOLDER',
        checkedOutBy: String(existing.userId),
      })
    }

    project.offlineCheckout = { userId: null, deviceId: null, grantId: null, checkedOutAt: null, expiresAt: null }
    await project.save()
    return res.status(200).send({ released: true })
  } catch (e) {
    console.error('[projects.checkin] error', e && (e.stack || e.message || e))
    return res.status(500).send({ error: 'Check-in failed' })
  }
})

module.exports = router;
