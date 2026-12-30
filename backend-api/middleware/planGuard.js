const Project = require('../models/project')
const plans = require('../config/plans')
const { isObjectId } = require('./validate')
const { requestProjectId } = require('./projectId')

function getPlansArray() {
  if (Array.isArray(plans)) return plans
  // fallback: convert object map to array
  return Object.keys(plans || {}).map(k => ({ key: k, ...(plans[k] || {}) }))
}

// Old projects can still say "basic" while their saved features are from a
// higher plan. Basic itself never has tasks, and has templates with spaces.
// (The website does the same: src/utils/planAccess.ts.)
function tierOf(project) {
  const tier = String(project.subscriptionTier || '').toLowerCase()
  if (tier === 'standard' || tier === 'premium') return tier
  const f = project.subscriptionFeatures || {}
  if (f.tasks === true) return 'premium'
  if (f.spaces === true && f.templates !== true) return 'standard'
  return 'basic'
}

function getPlan(project) {
  const list = getPlansArray()
  if (!project) return list[0]
  // Prefer Stripe price mapping when it is configured/mapped, then fall back to tier.
  const priceId = project.stripePriceId || project.priceId
  if (priceId) {
    const byPrice = list.find(p => p.priceId === priceId)
    if (byPrice) return byPrice
  }
  const tier = tierOf(project)
  return list.find(p => String(p.key || '').toLowerCase() === tier) || list[0]
}

async function loadProject(projectId) {
  if (!projectId) return null
  try {
    // Include stripePriceId so getPlan can prefer price-based resolution.
    return await Project.findById(projectId).select('subscriptionTier subscriptionFeatures team stripePriceId').lean()
  } catch (e) { return null }
}

// Tests don't set up subscriptions, so features aren't gated in test mode.
function gatingOff() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'test'
}

/** Whether the project's plan has this feature. */
function planIncludes(project, featureKey) {
  if (gatingOff()) return true
  const plan = getPlan(project)
  return Boolean(plan && plan.features && plan.features[featureKey] === true)
}

/** How many of a resource the project's plan allows; 0 when the plan doesn't have it. */
function planLimit(project, resourceKey) {
  const plan = getPlan(project)
  const limit = (plan && plan.limits && plan.limits[resourceKey]) || 0
  return limit <= 0 && gatingOff() ? Infinity : limit
}

// Ensure a feature is enabled for the project's plan.
function requireFeature(featureKey) {
  return async function featureGuard(req, res, next) {
    if (gatingOff()) return next();
    let projectId
    try {
      projectId = requestProjectId(req) || req.params?.id || req.body?.id
    } catch (e) {
      return res.status(400).json({ error: e.message, code: 'PROJECT_ID_INVALID' })
    }
    if (!projectId) return res.status(400).json({ error: 'projectId is required', code: 'PROJECT_ID_REQUIRED' })
    if (!isObjectId(projectId)) return res.status(400).json({ error: 'Invalid projectId', code: 'PROJECT_ID_INVALID' })
    const project = await loadProject(projectId)
    // If the provided projectId does not resolve to a project, return a clear error
    // instead of silently falling back to the basic plan which can cause confusing 403s.
    if (!project) {
      return res.status(404).json({ error: 'Project not found', code: 'PROJECT_NOT_FOUND', projectId })
    }
    if (!planIncludes(project, featureKey)) {
      const plan = getPlan(project)
      return res.status(403).json({
        error: `Feature not available on current plan: ${featureKey}`,
        code: 'FEATURE_NOT_IN_PLAN',
        feature: featureKey,
        tier: project?.subscriptionTier || 'unknown',
        resolvedPlanKey: plan?.key || 'unknown',
        resolvedPriceId: plan?.priceId || null,
        projectStripePriceId: project?.stripePriceId || null,
      })
    }
    return next()
  }
}

// Enforce numeric limits for a resource (e.g., issues/equipment/team).
// countFn should return the current count for the project.
function enforceLimit(resourceKey, countFn) {
  return async function limitGuard(req, res, next) {
    const projectId =
      req.body?.projectId ||
      req.body?.project ||
      req.query?.projectId ||
      req.params?.projectId ||
      req.params?.id ||
      req.body?.id;
    if (!projectId) return res.status(400).json({ error: 'projectId is required', code: 'PROJECT_ID_REQUIRED' })
    if (!isObjectId(projectId)) return res.status(400).json({ error: 'Invalid projectId', code: 'PROJECT_ID_INVALID' })
    const project = await loadProject(projectId)
    const limit = planLimit(project, resourceKey)
    if (limit <= 0) {
      return res.status(403).json({ error: `Feature not available on current plan: ${resourceKey}`, code: 'FEATURE_NOT_IN_PLAN', feature: resourceKey, tier: project?.subscriptionTier || 'basic' })
    }
    const current = await countFn(projectId)
    if (current >= limit) {
      return res.status(402).json({ error: `${resourceKey} limit reached`, code: 'PLAN_LIMIT_REACHED', resource: resourceKey, limit, current })
    }
    return next()
  }
}

module.exports = { requireFeature, enforceLimit, getPlan, planIncludes, planLimit }
