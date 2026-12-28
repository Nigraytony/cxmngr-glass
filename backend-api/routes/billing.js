const express = require('express');
const router = express.Router();
let stripe = null;
const mongoose = require('mongoose');
if (process.env.STRIPE_SECRET_KEY) {
  try {
    stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
  } catch (e) {
    console.error('[startup] Failed to init Stripe:', e && e.message);
  }
} else {
  console.warn('[startup] STRIPE_SECRET_KEY not set; billing endpoints disabled.');
}
const crypto = require('crypto');
const Project = require('../models/project');
const ProjectAddOnPurchase = require('../models/projectAddOnPurchase');
const User = require('../models/user');
const plans = require('../config/plans');
const { auth } = require('../middleware/auth');
const { isObjectId, requireBodyField, requireObjectIdBody, requireObjectIdParam } = require('../middleware/validate');

function normalizeShortString(value, { maxLen = 128 } = {}) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (s.length > maxLen) return null;
  return s;
}

function isStripeIdLike(value, prefix) {
  const s = normalizeShortString(value, { maxLen: 128 });
  if (!s) return false;
  if (prefix && !s.startsWith(prefix)) return false;
  // Stripe IDs are typically alphanumeric with underscores.
  if (!/^[a-zA-Z0-9_]+$/.test(s)) return false;
  return true;
}

function validateProrationBehavior(value) {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).trim();
  const allowed = new Set(['create_prorations', 'always_invoice', 'none']);
  return allowed.has(s) ? s : null;
}

// Helper to determine if the requester can manage billing for this project.
function canManageBilling(user, project) {
  if (!user || !project) return false;
  const userId = String(user._id || user.id || '');
  const userEmail = user.email ? String(user.email).toLowerCase() : null;
  const role = user.role || 'user';

  // Global roles can manage billing for all projects.
  if (role === 'globaladmin' || role === 'superadmin') return true;

  // Billing admin is explicitly allowed.
  if (project.billingAdminUserId && String(project.billingAdminUserId) === userId) return true;

  // Project team admins can manage billing.
  const team = Array.isArray(project.team) ? project.team : [];
  const member = team.find((t) => {
    try {
      if (!t) return false;
      if (t._id && String(t._id) === userId) return true;
      if (t.email && userEmail && String(t.email).toLowerCase() === userEmail) return true;
      return false;
    } catch (e) {
      return false;
    }
  });
  if (member && (member.role === 'admin' || member.role === 'globaladmin')) return true;

  return false;
}

// Simple ping endpoint to verify connectivity without auth
router.get('/ping', (req, res) => {
  console.log('[stripe-ping] ping received');
  res.json({ ok: true });
});

// Validate project id on all /project/:id/* routes to avoid CastErrors and 500s.
router.use('/project/:id', requireObjectIdParam('id'));

async function ensureStripeCustomer(user) {
  if (!stripe) throw new Error('Stripe not configured');
  if (user.stripeCustomerId) {
    // Validate the stored customer ID against Stripe. If it belongs to the wrong
    // mode (e.g. a test-mode cus_ stored when now running in live mode), Stripe
    // returns a 'no such customer' error — in that case, clear and create a fresh one.
    try {
      const existing = await stripe.customers.retrieve(String(user.stripeCustomerId));
      if (existing && !existing.deleted) return user.stripeCustomerId;
    } catch (e) {
      // Invalid or wrong-mode customer — fall through to create a new one
      console.warn('[stripe] stored stripeCustomerId invalid, creating new customer:', user.stripeCustomerId, e && e.message);
      user.stripeCustomerId = null;
      await user.save();
    }
  }
  const customer = await stripe.customers.create({ email: user.email, metadata: { userId: String(user._id) } });
  user.stripeCustomerId = customer.id;
  await user.save();
  return customer.id;
}

// Resolve the Stripe customer id for a project: prefer billing admin, then subscription.customer, then requester.
async function resolveBillingCustomerId(project, requester) {
  let customerId = null;
  // Prefer explicit billing admin user
  if (project.billingAdminUserId) {
    const billingUser = await User.findById(project.billingAdminUserId);
    if (billingUser && stripe) {
      try { customerId = await ensureStripeCustomer(billingUser); } catch (e) {}
    }
  }
  // If not found, inspect subscription for its customer
  if (!customerId && project.stripeSubscriptionId && stripe) {
    try {
      const sub = await stripe.subscriptions.retrieve(String(project.stripeSubscriptionId));
      if (sub && sub.customer) customerId = sub.customer;
    } catch (e) {
      // ignore subscription fetch errors
    }
  }
  // Fallback: use requester
  if (!customerId && requester && stripe) {
    try { customerId = await ensureStripeCustomer(requester); } catch (e) {}
  }
  return customerId;
}

// Billing summary for a project (viewable by billing admin, project admin, or global/super admins)
router.get('/project/:id/summary', auth, async (req, res) => {
  try {
    const projectId = req.params.id;
    if (!projectId) return res.status(400).json({ error: 'project id required' });

    const project = await Project.findById(projectId).lean();
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (!canManageBilling(req.user, project)) {
      return res.status(403).json({ error: 'Not authorized to view billing for this project' });
    }

    // Build plan lookup maps for convenience
    const planByPriceId = {};
    if (Array.isArray(plans)) {
      for (const p of plans) {
        if (p && p.priceId) planByPriceId[p.priceId] = p;
      }
    }

    const plan = planByPriceId[project.stripePriceId] || null;
    const billingAdminUser = project.billingAdminUserId
      ? await User.findById(project.billingAdminUserId).select('_id email firstName lastName').lean()
      : null;

    const summary = {
      projectId: String(project._id),
      subscriptionId: project.stripeSubscriptionId || null,
      priceId: project.stripePriceId || null,
      plan: plan
        ? {
            key: plan.key,
            label: plan.label,
            priceId: plan.priceId,
            summary: plan.summary,
            features: plan.features || [],
          }
        : null,
      status: project.stripeSubscriptionStatus || project.status || null,
      currentPeriodEnd: project.stripeCurrentPeriodEnd || null,
      cancelAtPeriodEnd: project.stripeCancelAtPeriodEnd || false,
      canceledAt: project.stripeCanceledAt || null,
      dunning: {
        isPastDue: Boolean(project.stripeIsPastDue),
        lastPaymentStatus: project.stripeLastPaymentStatus || null,
        lastInvoiceId: project.stripeLastInvoiceId || null,
        lastInvoiceStatus: project.stripeLastInvoiceStatus || null,
      },
      trial: {
        started: Boolean(project.trialStarted),
        start: project.trialStart || project.trialStartedAt || null,
        end: project.trialEnd || null,
      },
      billingAdmin: billingAdminUser
        ? {
            userId: String(billingAdminUser._id),
            email: billingAdminUser.email,
            name: [billingAdminUser.firstName, billingAdminUser.lastName].filter(Boolean).join(' ') || null,
          }
        : project.billingAdminUserId
          ? { userId: String(project.billingAdminUserId) }
          : null,
      defaultPaymentMethod: project.stripeDefaultPaymentMethod || null,
      hasStripe: Boolean(stripe),
    };

    // Optionally enrich from Stripe subscription to keep payment method snapshot fresh
    if (stripe && project.stripeSubscriptionId) {
      try {
        const sub = await stripe.subscriptions.retrieve(project.stripeSubscriptionId, {
          expand: ['default_payment_method', 'latest_invoice.payment_intent', 'discount.coupon', 'latest_invoice.discount.coupon'],
        });
        if (sub && sub.default_payment_method && typeof sub.default_payment_method === 'object') {
          const pm = sub.default_payment_method;
          summary.defaultPaymentMethod = {
            id: pm.id,
            brand: pm.card && pm.card.brand,
            last4: pm.card && pm.card.last4,
            exp_month: pm.card && pm.card.exp_month,
            exp_year: pm.card && pm.card.exp_year,
            funding: pm.card && pm.card.funding,
            cardholder: pm.billing_details && pm.billing_details.name,
          };
          // Persist snapshot on project for quicker reads later
          try {
            await Project.findByIdAndUpdate(project._id, { stripeDefaultPaymentMethod: summary.defaultPaymentMethod });
          } catch (e) {
            console.warn('[billing-summary] failed to persist payment method snapshot', e && e.message);
          }
        }
        // Keep cancellation flags in sync if they diverged
        if (sub && (sub.cancel_at_period_end !== project.stripeCancelAtPeriodEnd || sub.canceled_at)) {
          summary.cancelAtPeriodEnd = Boolean(sub.cancel_at_period_end);
          summary.canceledAt = sub.canceled_at ? new Date(sub.canceled_at * 1000) : null;
          try {
            await Project.findByIdAndUpdate(project._id, {
              stripeCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
              stripeCanceledAt: summary.canceledAt || null,
            });
          } catch (e) {
            console.warn('[billing-summary] failed to persist cancel flags', e && e.message);
          }
        }
        // Capture active promotion/discount info
        const discount = sub && sub.discount ? sub.discount : (sub && sub.latest_invoice && sub.latest_invoice.discount ? sub.latest_invoice.discount : null);
        if (discount && discount.coupon) {
          summary.promotion = {
            promotionCodeId: discount.promotion_code || null,
            couponId: discount.coupon.id,
            couponName: discount.coupon.name || null,
            percentOff: discount.coupon.percent_off || null,
            amountOff: discount.coupon.amount_off != null ? (discount.coupon.amount_off / 100) : null,
            currency: discount.coupon.currency || 'usd',
            duration: discount.coupon.duration || null,
          };
        }
      } catch (e) {
        console.warn('[billing-summary] stripe subscription fetch failed', e && e.message);
      }
    }

    return res.json(summary);
  } catch (err) {
    console.error('billing summary err', err);
    return res.status(500).json({ error: 'Failed to load billing summary' });
  }
});

// Preview a plan change (proration) for an existing subscription
router.post('/project/:id/plan/preview', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const { priceId, proration_behavior } = req.body || {};
    if (!priceId) return res.status(400).json({ error: 'priceId is required' });
    if (!isStripeIdLike(priceId, 'price_')) return res.status(400).json({ error: 'Invalid priceId' });
    const prorationBehavior = validateProrationBehavior(proration_behavior);
    if (proration_behavior && !prorationBehavior) return res.status(400).json({ error: 'Invalid proration_behavior' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!project.stripeSubscriptionId) return res.status(400).json({ error: 'Project does not have an active subscription' });

    const sub = await stripe.subscriptions.retrieve(String(project.stripeSubscriptionId));
    const currentItem = sub.items && sub.items.data && sub.items.data[0];
    if (!currentItem) return res.status(400).json({ error: 'Subscription has no items to preview' });

    const upcoming = await stripe.invoices.retrieveUpcoming({
      customer: sub.customer,
      subscription: sub.id,
      subscription_items: [{ id: currentItem.id, price: priceId }],
      // If client asks to disable proration, propagate; otherwise let Stripe default to proration
      proration_behavior: prorationBehavior || undefined,
      expand: ['lines.data.discounts', 'discounts', 'total_discount_amounts.discount'],
    });

    return res.json({
      amount_due: upcoming.amount_due != null ? (upcoming.amount_due / 100) : null,
      currency: upcoming.currency || 'usd',
      next_payment_attempt: upcoming.next_payment_attempt ? new Date(upcoming.next_payment_attempt * 1000) : null,
      period_end: upcoming.period_end ? new Date(upcoming.period_end * 1000) : null,
      lines: Array.isArray(upcoming.lines?.data) ? upcoming.lines.data.map(l => ({
        id: l.id,
        description: l.description,
        amount: l.amount != null ? (l.amount / 100) : null,
        proration: Boolean(l.proration),
      })) : [],
      discounts: upcoming.discounts || [],
      total_discount_amounts: upcoming.total_discount_amounts || [],
    });
  } catch (err) {
    console.error('plan preview error', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to preview plan change' });
  }
});

// Reconcile a project's missing stripeSubscriptionId by looking up subscriptions for its billing customer
router.post('/project/:id/reconcile-subscription', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    if (!projectId) return res.status(400).json({ error: 'project id required' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });

    // If already linked, return current state
    if (project.stripeSubscriptionId) {
      return res.json({ ok: true, subscriptionId: project.stripeSubscriptionId, status: project.stripeSubscriptionStatus || null });
    }

    const customerId = await resolveBillingCustomerId(project, req.user);
    if (!customerId) return res.status(400).json({ error: 'Unable to resolve billing customer for project' });

    // Fetch recent subscriptions for this customer
    const subResp = await stripe.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: 20,
      expand: ['data.items.data.price']
    });
    const subs = Array.isArray(subResp.data) ? subResp.data : [];
    if (!subs.length) return res.status(404).json({ error: 'No subscriptions found for billing customer' });

    // Prefer active/trialing/past_due
    const preferred = subs.find(s => ['active', 'trialing', 'past_due'].includes(String(s.status))) || subs[0];
    if (!preferred) return res.status(404).json({ error: 'No suitable subscription found' });

    const firstItem = preferred.items && preferred.items.data && preferred.items.data[0];
    const priceId = firstItem && firstItem.price && firstItem.price.id ? firstItem.price.id : (project.stripePriceId || null);

    // Apply plan defaults immediately so the project UI can gate features correctly
    // without requiring a manual “reset features to plan defaults”.
    let planKey = null
    let planDefaults = null
    try {
      if (Array.isArray(plans) && priceId) {
        const byPrice = plans.find(p => p && String(p.priceId) === String(priceId))
        if (byPrice) {
          planKey = byPrice.key || null
          planDefaults = byPrice.features || null
        }
      }
    } catch (e) { /* ignore */ }

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionId: preferred.id,
      stripeSubscriptionStatus: preferred.status,
      stripeCurrentPeriodEnd: preferred.current_period_end ? new Date(preferred.current_period_end * 1000) : null,
      stripeCancelAtPeriodEnd: Boolean(preferred.cancel_at_period_end),
      stripeCanceledAt: preferred.canceled_at ? new Date(preferred.canceled_at * 1000) : null,
      stripePriceId: priceId || project.stripePriceId || null,
      isActive: ['active', 'trialing', 'past_due'].includes(preferred.status),
      ...(planKey ? { subscriptionTier: planKey } : {}),
      ...(planDefaults ? { subscriptionFeatures: planDefaults } : {}),
    });

    return res.json({ ok: true, subscriptionId: preferred.id, status: preferred.status, priceId: priceId || null });
  } catch (err) {
    console.error('reconcile-subscription error', err && err.message ? err.message : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to reconcile subscription' });
  }
});

// Change plan (update the price on the existing Stripe subscription item)
// Preserves trial_end when subscription is in trialing state, so trial does not reset.
router.post('/project/:id/change-plan', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const { priceId, proration_behavior } = req.body || {};
    if (!priceId) return res.status(400).json({ error: 'priceId is required' });
    if (!isStripeIdLike(priceId, 'price_')) return res.status(400).json({ error: 'Invalid priceId' });
    const prorationBehavior = validateProrationBehavior(proration_behavior);
    if (proration_behavior && !prorationBehavior) return res.status(400).json({ error: 'Invalid proration_behavior' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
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

    // Determine plan defaults for subscriptionFeatures by matching priceId
    let planDefaults = null;
    let planKey = null;
    try {
      if (Array.isArray(plans)) {
        const byPrice = plans.find(p => p && String(p.priceId) === String(priceId));
        planDefaults = (byPrice && byPrice.features) || null;
        planKey = (byPrice && byPrice.key) || null;
      }
    } catch (e) { /* ignore plan mapping errors */ }

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionId: updated.id,
      stripePriceId: priceId,
      stripeSubscriptionStatus: updated.status,
      stripeCurrentPeriodEnd: updated.current_period_end ? new Date(updated.current_period_end * 1000) : null,
      stripeCancelAtPeriodEnd: Boolean(updated.cancel_at_period_end),
      stripeCanceledAt: updated.canceled_at ? new Date(updated.canceled_at * 1000) : null,
      isActive: ['active', 'trialing', 'past_due'].includes(updated.status),
      trialEnd: nextTrialEnd || project.trialEnd || null,
      trialStarted: project.trialStarted || Boolean(updated.trial_end),
      // Reset subscriptionFeatures to plan defaults unless explicitly preserved by client
      ...(planDefaults ? { subscriptionFeatures: planDefaults } : {}),
      ...(planKey ? { subscriptionTier: planKey } : {}),
    });

    return res.json({ ok: true, status: updated.status, priceId });
  } catch (err) {
    console.error('change-plan error', err && err.message ? err.message : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to change plan' });
  }
});

// Cancel subscription (default: at period end)
router.post('/project/:id/cancel', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const { atPeriodEnd = true } = req.body || {};

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!project.stripeSubscriptionId) return res.status(400).json({ error: 'Project does not have an active subscription' });

    let sub = null;
    if (atPeriodEnd) {
      sub = await stripe.subscriptions.update(String(project.stripeSubscriptionId), { cancel_at_period_end: true });
    } else {
      sub = await stripe.subscriptions.cancel(String(project.stripeSubscriptionId));
    }

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionStatus: sub.status,
      stripeCurrentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
      stripeCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      stripeCanceledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000) : null,
      isActive: ['active', 'trialing', 'past_due'].includes(sub.status),
    });

    return res.json({ ok: true, status: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, canceledAt: sub.canceled_at });
  } catch (err) {
    console.error('cancel subscription error', err && err.message ? err.message : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to cancel subscription' });
  }
});

// Resume subscription (undo cancel_at_period_end)
router.post('/project/:id/resume', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!project.stripeSubscriptionId) return res.status(400).json({ error: 'Project does not have an active subscription' });

    const sub = await stripe.subscriptions.update(String(project.stripeSubscriptionId), { cancel_at_period_end: false });

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionStatus: sub.status,
      stripeCurrentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
      stripeCancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      stripeCanceledAt: sub.canceled_at ? new Date(sub.canceled_at * 1000) : null,
      isActive: ['active', 'trialing', 'past_due'].includes(sub.status),
    });

    return res.json({ ok: true, status: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, canceledAt: sub.canceled_at });
  } catch (err) {
    console.error('resume subscription error', err && err.message ? err.message : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to resume subscription' });
  }
});

// Change billing admin for a project (metadata + local fields)
router.post('/project/:id/billing-admin', auth, async (req, res) => {
  try {
    const projectId = req.params.id;
    const { userId: newBillingAdminUserId, email } = req.body || {};
    if (!newBillingAdminUserId && !email) return res.status(400).json({ error: 'userId or email is required' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to change billing admin' });

    let newUser = null;
    // Prefer ObjectId lookup when valid
    if (newBillingAdminUserId && mongoose.Types.ObjectId.isValid(String(newBillingAdminUserId))) {
      try { newUser = await User.findById(newBillingAdminUserId); } catch (e) { /* ignore */ }
    }
    // Email lookup
    if (!newUser && email) {
      const normalized = String(email).trim().toLowerCase();
      newUser = await User.findOne({ email: normalized }).catch(() => null);
    }
    // Fallback: only try string id lookup when ObjectId is valid to avoid cast errors
    if (!newUser && newBillingAdminUserId && mongoose.Types.ObjectId.isValid(String(newBillingAdminUserId))) {
      newUser = await User.findOne({ _id: newBillingAdminUserId }).catch(() => null);
    }
    if (!newUser) return res.status(404).json({ error: 'Target user not found' });

    // Ensure the new billing admin is part of the project team (by id or email).
    const team = Array.isArray(project.team) ? project.team : [];
    const inTeam = team.some((t) => {
      try {
        if (!t) return false;
        if (t._id && String(t._id) === String(newUser._id)) return true;
        if (t.email && String(t.email).toLowerCase() === String(newUser.email).toLowerCase()) return true;
        return false;
      } catch (e) {
        return false;
      }
    });
    if (!inTeam) return res.status(400).json({ error: 'User must be a project member to become billing admin' });

    // Persist billing admin locally
    await Project.findByIdAndUpdate(projectId, {
      billingAdminUserId: newUser._id,
      billingAdminSetBy: req.user && req.user._id ? req.user._id : null,
      billingAdminSetAt: new Date(),
    });

    // Update subscription metadata to reflect new billing admin (best-effort)
    if (stripe && project.stripeSubscriptionId) {
      try {
        await stripe.subscriptions.update(String(project.stripeSubscriptionId), {
          metadata: {
            ...(project.billingAdminUserId ? { previousBillingAdminUserId: String(project.billingAdminUserId) } : {}),
            billingAdminUserId: String(newUser._id),
            projectId: String(project._id),
          },
        });
      } catch (e) {
        console.warn('[billing-admin] failed to update subscription metadata', e && e.message);
      }
    }

    return res.json({
      ok: true,
      billingAdminUserId: String(newUser._id),
      billingAdminEmail: newUser.email,
      name: [newUser.firstName, newUser.lastName].filter(Boolean).join(' ') || null,
    });
  } catch (err) {
    console.error('billing admin change error', err && err.message ? err.message : err);
    return res.status(500).json({ error: 'Failed to change billing admin' });
  }
});

// Create a setup intent for updating payment method (billing admin or managing admin)
router.post('/project/:id/setup-intent', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });

    // Prefer the billing admin as the customer; fall back to current user
    let billingUser = null;
    if (project.billingAdminUserId) {
      billingUser = await User.findById(project.billingAdminUserId);
    }
    if (!billingUser) billingUser = req.user;
    if (!billingUser) return res.status(400).json({ error: 'Billing user not available' });

    const customerId = await ensureStripeCustomer(billingUser);
    const intent = await stripe.setupIntents.create({
      customer: customerId,
      usage: 'off_session',
      metadata: { projectId: String(project._id), userId: String(billingUser._id) },
    });

    return res.json({ client_secret: intent.client_secret, customerId });
  } catch (err) {
    console.error('setup-intent error', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to create setup intent' });
  }
});

// Attach a payment method and set as default for the subscription/customer
router.post('/project/:id/payment-method', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const { paymentMethodId } = req.body || {};
    if (!paymentMethodId) return res.status(400).json({ error: 'paymentMethodId is required' });
    if (!isStripeIdLike(paymentMethodId, 'pm_')) return res.status(400).json({ error: 'Invalid paymentMethodId' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });

    // Use billing admin or current user as customer owner
    let billingUser = null;
    if (project.billingAdminUserId) billingUser = await User.findById(project.billingAdminUserId);
    if (!billingUser) billingUser = req.user;
    if (!billingUser) return res.status(400).json({ error: 'Billing user not available' });

    const customerId = await ensureStripeCustomer(billingUser);

    // Attach payment method to the customer and set default
    await stripe.paymentMethods.attach(paymentMethodId, { customer: customerId });
    await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } });

    // If a subscription exists, set its default payment method
    if (project.stripeSubscriptionId) {
      try {
        await stripe.subscriptions.update(String(project.stripeSubscriptionId), { default_payment_method: paymentMethodId });
      } catch (e) {
        console.warn('[payment-method] failed to set default on subscription', e && e.message);
      }
    }

    // Fetch PM for snapshot
    let pm = null;
    try {
      pm = await stripe.paymentMethods.retrieve(paymentMethodId);
    } catch (e) {
      // best-effort
    }

    const snapshot = pm && pm.card ? {
      id: pm.id,
      brand: pm.card.brand,
      last4: pm.card.last4,
      exp_month: pm.card.exp_month,
      exp_year: pm.card.exp_year,
      funding: pm.card.funding,
      cardholder: pm.billing_details && pm.billing_details.name,
    } : null;

    if (snapshot) {
      try {
        await Project.findByIdAndUpdate(projectId, { stripeDefaultPaymentMethod: snapshot });
      } catch (e) {
        console.warn('[payment-method] failed to persist PM snapshot', e && e.message);
      }
    }

    return res.json({ ok: true, paymentMethod: snapshot || { id: paymentMethodId } });
  } catch (err) {
    console.error('payment-method error', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to update payment method' });
  }
});

// List saved payment methods (cards) for the project's billing customer
router.get('/project/:id/payment-methods', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to view billing for this project' });

    const customerId = await resolveBillingCustomerId(project, req.user);
    // No customer yet (pre-subscription) — return empty list rather than an error.
    if (!customerId) return res.json({ items: [], defaultPaymentMethodId: null });

    let pmData = [];
    let defaultPmId = null;
    try {
      const pmList = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 20 });
      pmData = Array.isArray(pmList.data) ? pmList.data : [];
      try {
        const cust = await stripe.customers.retrieve(customerId);
        defaultPmId = cust && cust.invoice_settings ? cust.invoice_settings.default_payment_method : null;
      } catch (e) {
        // ignore — default PM is best-effort
      }
    } catch (stripeErr) {
      // Customer may not exist in the current Stripe mode (e.g. test vs live key mismatch).
      // Log for diagnostics but return empty list so the UI shows a clean empty state.
      const msg = stripeErr && (stripeErr.raw ? stripeErr.raw.message : stripeErr.message);
      console.warn('[payment-methods] Stripe error, returning empty list:', msg);
    }

    const items = pmData.map((pm) => ({
      id: pm.id,
      brand: pm.card && pm.card.brand,
      last4: pm.card && pm.card.last4,
      exp_month: pm.card && pm.card.exp_month,
      exp_year: pm.card && pm.card.exp_year,
      funding: pm.card && pm.card.funding,
      isDefault: defaultPmId ? String(defaultPmId) === String(pm.id) : false,
      billing_details: pm.billing_details || {},
    }));

    return res.json({ items, defaultPaymentMethodId: defaultPmId || null });
  } catch (err) {
    console.error('list payment methods err', err && err.raw ? err.raw : err);
    return res.status(500).json({ error: 'Failed to list payment methods' });
  }
});

// Detach a payment method from the billing customer
router.delete('/project/:id/payment-methods/:pmId', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const pmId = req.params.pmId;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!pmId) return res.status(400).json({ error: 'payment method id required' });
    if (!isStripeIdLike(pmId, 'pm_')) return res.status(400).json({ error: 'Invalid payment method id' });

    // Ensure the PM belongs to the project's billing customer
    const customerId = await resolveBillingCustomerId(project, req.user);
    if (!customerId) return res.status(400).json({ error: 'No billing customer found' });
    try {
      const pm = await stripe.paymentMethods.retrieve(pmId);
      if (pm && pm.customer && String(pm.customer) !== String(customerId)) {
        return res.status(403).json({ error: 'Payment method does not belong to this project customer' });
      }
    } catch (e) {
      // If retrieval fails, continue to detach attempt; Stripe will error if invalid
    }

    const detached = await stripe.paymentMethods.detach(pmId);

    // Clear stored snapshot if it matches
    if (project.stripeDefaultPaymentMethod && project.stripeDefaultPaymentMethod.id === pmId) {
      try {
        await Project.findByIdAndUpdate(projectId, { stripeDefaultPaymentMethod: null });
      } catch (e) {
        console.warn('[payment-method.detach] failed to clear snapshot', e && e.message);
      }
    }

    return res.json({ ok: true, detached: detached && detached.id });
  } catch (err) {
    console.error('detach payment method err', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to detach payment method' });
  }
});

// Apply a promotion code to an existing subscription
router.post('/project/:id/promotion', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = req.params.id;
    const { code } = req.body || {};
    const normalizedCode = normalizeShortString(code, { maxLen: 64 });
    if (!normalizedCode) return res.status(400).json({ error: 'promotion code is required' });

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });
    if (!project.stripeSubscriptionId) return res.status(400).json({ error: 'Project does not have an active subscription' });

    // Look up promotion code by its human-friendly code
    const promoList = await stripe.promotionCodes.list({ code: normalizedCode, active: true, limit: 1 });
    const promo = Array.isArray(promoList.data) && promoList.data[0] ? promoList.data[0] : null;
    if (!promo) return res.status(404).json({ error: 'Promotion code not found or inactive' });

    const updated = await stripe.subscriptions.update(String(project.stripeSubscriptionId), {
      promotion_code: promo.id,
    });

    await Project.findByIdAndUpdate(projectId, {
      stripeSubscriptionStatus: updated.status,
      stripeCurrentPeriodEnd: updated.current_period_end ? new Date(updated.current_period_end * 1000) : null,
      isActive: ['active', 'trialing', 'past_due'].includes(updated.status),
    });

    return res.json({ ok: true, promotionCodeId: promo.id, subscriptionStatus: updated.status });
  } catch (err) {
    console.error('apply promotion err', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Failed to apply promotion code' });
  }
});

// Create Checkout Session for subscribing a project
router.post('/create-checkout-session', auth, requireBodyField('projectId'), requireObjectIdBody('projectId'), async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const { projectId, planKey, promotionCode } = req.body;
    // Resolve planKey to priceId server-side; support direct priceId for backward-compat
    let priceId = null;
    if (planKey) {
      const plan = Array.isArray(plans) ? plans.find(p => p.key === planKey) : null;
      if (!plan) return res.status(400).json({ error: 'Invalid plan key' });
      priceId = plan.priceId;
    }
    if (!priceId && req.body.priceId) priceId = req.body.priceId;

    if (!priceId) return res.status(400).json({ error: 'priceId required' });
    if (!isStripeIdLike(priceId, 'price_')) return res.status(400).json({ error: 'Invalid priceId' });
    if (promotionCode && !isStripeIdLike(promotionCode, 'promo_')) return res.status(400).json({ error: 'Invalid promotionCode' });

    const user = req.user;
    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (!canManageBilling(user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });

    const customerId = await resolveBillingCustomerId(project, user);
    if (!customerId) return res.status(500).json({ error: 'Failed to resolve billing customer' });

    // One fixed trial per project
    const firstTimeTrial = !project.trialStarted && !project.stripeSubscriptionId;
    const TRIAL_SECONDS = 15 * 24 * 60 * 60;
    let trialEndTs = null;
    if (firstTimeTrial) {
      const startDate = project.trialStart || project.trialStartedAt || project.createdAt || new Date();
      trialEndTs = Math.floor((new Date(startDate).getTime() + (TRIAL_SECONDS * 1000)) / 1000);
    }

    const sessionParams = {
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      ...(firstTimeTrial ? {
        subscription_data: {
          trial_end: trialEndTs,
          metadata: { projectId: String(project._id), userId: String(user._id) },
        }
      } : {
        subscription_data: {
          metadata: { projectId: String(project._id), userId: String(user._id) },
        }
      }),
      success_url: `${process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173'}/app/projects/edit/${project._id}?checkout=success`,
      cancel_url: `${process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173'}/app/projects/edit/${project._id}?checkout=cancel`,
      client_reference_id: String(project._id),
      metadata: { projectId: String(project._id), userId: String(user._id) },
    };
    // Stripe rejects a session that sets both `discounts` and `allow_promotion_codes`.
    // Pre-apply a specific code when provided; otherwise expose the promo-code field.
    if (promotionCode) {
      sessionParams.discounts = [{ promotion_code: promotionCode }];
    } else {
      sessionParams.allow_promotion_codes = true;
    }

    // Persist intended price + plan defaults on project so UI gating is consistent
    // even before Stripe has linked a subscription (webhook/reconcile).
    try {
      const planByPriceId = {};
      if (Array.isArray(plans)) {
        for (const p of plans) {
          if (p && p.priceId) planByPriceId[p.priceId] = p;
        }
      }
      const plan = planByPriceId[priceId] || null;
      project.stripePriceId = priceId;
      if (plan && plan.key) project.subscriptionTier = String(plan.key);
      if (plan && plan.features && typeof plan.features === 'object') project.subscriptionFeatures = plan.features;
      await project.save();
    } catch (e) {
      console.warn('[stripe] failed to persist priceId on project', e && e.message);
    }

    // Idempotency key
    let idempotencyKey;
    try {
      const hash = crypto.createHash('sha256').update(JSON.stringify(sessionParams)).digest('hex');
      idempotencyKey = `proj_${project._id}_session_${hash}`;
    } catch (e) {
      idempotencyKey = `proj_${project._id}_session_${Date.now()}`;
    }

    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });

    if (firstTimeTrial) {
      try {
        const startDate = project.trialStart || project.trialStartedAt || project.createdAt || new Date();
        await Project.findByIdAndUpdate(project._id, {
          trialStarted: true,
          trialStart: startDate,
          trialEnd: trialEndTs ? new Date(trialEndTs * 1000) : (project.trialEnd || null),
        });
      } catch (e) {
        console.warn('[stripe] failed to persist trial window on project', e && e.message);
      }
    }

    return res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe session creation error', err && err.raw ? err.raw : err);
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message });
    return res.status(500).json({ error: 'Stripe session error' });
  }
});

// Create Checkout Session for one-time paid add-ons (e.g., OPR Workshop)
router.post('/project/:id/addons/opr/checkout', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' })

    const projectId = String(req.params.id)
    const project = await Project.findById(projectId)
    if (!project) return res.status(404).json({ error: 'Project not found' })
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' })

    const priceId = String(process.env.STRIPE_OPR_WORKSHOP_PRICE_ID || '').trim()
    if (!priceId) return res.status(503).json({ error: 'OPR price is not configured', code: 'OPR_PRICE_NOT_CONFIGURED' })
    if (!isStripeIdLike(priceId, 'price_')) return res.status(500).json({ error: 'Invalid OPR price configuration', code: 'OPR_PRICE_INVALID' })

    const customerId = await resolveBillingCustomerId(project, req.user)
    if (!customerId) return res.status(500).json({ error: 'Failed to resolve billing customer' })

    const baseUrl = process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173'
    const successUrl = `${baseUrl}/app/projects/edit/${project._id}?tab=subscription&addon=opr&checkout=success`
    const cancelUrl = `${baseUrl}/app/projects/edit/${project._id}?tab=subscription&addon=opr&checkout=cancel`

    const sessionParams = {
      mode: 'payment',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      // Show the "Add promotion code" field on the hosted checkout page so a
      // customer can apply a coupon (validated against active Stripe promo codes).
      allow_promotion_codes: true,
      client_reference_id: String(project._id),
      metadata: {
        projectId: String(project._id),
        userId: String(req.user._id),
        addonKey: 'oprWorkshop',
      },
    }

    let idempotencyKey
    try {
      const hash = crypto.createHash('sha256').update(JSON.stringify(sessionParams)).digest('hex')
      idempotencyKey = `proj_${project._id}_addon_opr_${hash}`
    } catch (e) {
      idempotencyKey = `proj_${project._id}_addon_opr_${Date.now()}`
    }

    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey })
    return res.json({ url: session.url })
  } catch (err) {
    console.error('[stripe] add-on checkout session error', err && err.raw ? err.raw : err)
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message })
    return res.status(500).json({ error: 'Stripe session error' })
  }
})

// Reconcile one-time add-on purchase (e.g., if webhook was delayed/missed)
router.post('/project/:id/addons/opr/reconcile', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' })

    const projectId = String(req.params.id)
    const project = await Project.findById(projectId)
    if (!project) return res.status(404).json({ error: 'Project not found' })
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' })

    const customerId = await resolveBillingCustomerId(project, req.user)
    if (!customerId) return res.status(500).json({ error: 'Failed to resolve billing customer' })

    // Find the most recent completed Checkout Session that matches this add-on.
    const sessions = await stripe.checkout.sessions.list({ customer: customerId, limit: 50 })
    const data = Array.isArray(sessions?.data) ? sessions.data : []
    const candidates = data.filter((s) => {
      const mode = String(s.mode || '').toLowerCase()
      const status = String(s.status || '').toLowerCase()
      const paymentStatus = String(s.payment_status || '').toLowerCase()
      const meta = s.metadata || {}
      const addonKey = String(meta.addonKey || '')
      const metaProjectId = String(meta.projectId || '')
      const refProjectId = String(s.client_reference_id || '')
      if (mode !== 'payment') return false
      if (status !== 'complete') return false
      if (!(paymentStatus === 'paid' || paymentStatus === 'no_payment_required')) return false
      if (addonKey !== 'oprWorkshop') return false
      return metaProjectId === projectId || refProjectId === projectId
    })

    if (candidates.length === 0) {
      return res.status(404).json({ error: 'No OPR add-on purchase found for this project', code: 'OPR_ADDON_NOT_FOUND' })
    }

    candidates.sort((a, b) => (Number(b.created || 0) - Number(a.created || 0)))
    const session = candidates[0]
    const meta = session.metadata || {}
    const purchasedAt = session.created ? new Date(session.created * 1000) : new Date()
    const purchase = {
      projectId,
      addonKey: 'oprWorkshop',
      stripeCheckoutSessionId: session.id || null,
      stripePaymentIntentId: session.payment_intent || null,
      amount: session.amount_total || null,
      currency: session.currency || null,
      status: 'paid',
      purchasedBy: meta.userId ? String(meta.userId) : (req.user && req.user._id ? String(req.user._id) : null),
      purchasedAt,
      raw: session,
    }

    await ProjectAddOnPurchase.findOneAndUpdate(
      {
        projectId,
        addonKey: 'oprWorkshop',
        ...(purchase.stripePaymentIntentId ? { stripePaymentIntentId: purchase.stripePaymentIntentId } : { stripeCheckoutSessionId: purchase.stripeCheckoutSessionId }),
      },
      { $set: purchase },
      { upsert: true, new: true }
    )

    await Project.findByIdAndUpdate(projectId, {
      $set: {
        'addons.oprWorkshop.enabled': true,
        'addons.oprWorkshop.purchasedAt': purchase.purchasedAt,
        'addons.oprWorkshop.stripeCheckoutSessionId': purchase.stripeCheckoutSessionId,
        'addons.oprWorkshop.stripePaymentIntentId': purchase.stripePaymentIntentId,
      },
    })

    return res.json({ ok: true, enabled: true, stripeCheckoutSessionId: purchase.stripeCheckoutSessionId })
  } catch (err) {
    console.error('[stripe] add-on reconcile error', err && err.raw ? err.raw : err)
    if (err && err.raw && err.raw.message) return res.status(400).json({ error: err.raw.message })
    return res.status(500).json({ error: 'Failed to reconcile add-on purchase' })
  }
})

// Create Billing Portal Session
router.post('/portal-session', auth, requireBodyField('projectId'), requireObjectIdBody('projectId'), async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const projectId = String(req.body.projectId);
    const project = await Project.findById(projectId).lean();
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to manage billing for this project' });

    const customerId = await resolveBillingCustomerId(project, req.user);
    if (!customerId) return res.status(500).json({ error: 'Failed to resolve billing customer' });
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:5173'}/account/billing-return`,
    });
    return res.json({ url: session.url });
  } catch (err) {
    console.error('create-portal-session err', err);
    res.status(500).json({ error: 'Failed to create portal session' });
  }
});

// GET /api/stripe/project/:id/transactions?type=all|invoice|charge&status=open|paid&start=ISO&end=ISO&page=1&limit=10&format=csv
  router.get('/project/:id/transactions', auth, async (req, res) => {
    try {
      if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
      const projectId = req.params.id;
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 10));
      const typeFilter = (req.query.type || 'all').toString().toLowerCase();
      const statusFilter = req.query.status ? req.query.status.toString().toLowerCase() : null;
      const format = (req.query.format || '').toString().toLowerCase();
      const start = req.query.start ? new Date(req.query.start) : null;
      const end = req.query.end ? new Date(req.query.end) : null;
      if (req.query.start && (!start || Number.isNaN(start.getTime()))) {
        return res.status(400).json({ error: 'Invalid start date' });
      }
      if (req.query.end && (!end || Number.isNaN(end.getTime()))) {
        return res.status(400).json({ error: 'Invalid end date' });
      }
      const created = {};
      if (start && !isNaN(start.getTime())) created.gte = Math.floor(start.getTime() / 1000);
      if (end && !isNaN(end.getTime())) created.lte = Math.floor(end.getTime() / 1000);

    const project = await Project.findById(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized' });

    // Strict project scoping: if the project is not linked to a subscription yet,
    // do not fall back to customer-wide history (it can include other projects).
    if (!project.stripeSubscriptionId) {
      return res.json({
        items: [],
        total: 0,
        page,
        limit,
        totalPages: 1,
        warning: 'Project is not linked to a subscription yet. Use “Reconcile subscription link” to connect billing before viewing transactions.',
      });
    }

    const customerId = await resolveBillingCustomerId(project, req.user);
    const fetchCount = Math.min(100, page * limit);

    const shouldFetchInvoices = typeFilter === 'all' || typeFilter === 'invoice' || typeFilter === 'invoices';
    const shouldFetchCharges = typeFilter === 'all' || typeFilter === 'charge' || typeFilter === 'charges';
    const transactions = [];

    if (shouldFetchInvoices) {
      const invoiceParams = {
        limit: fetchCount,
        status: statusFilter || undefined,
        created: Object.keys(created).length ? created : undefined,
      };
      invoiceParams.subscription = project.stripeSubscriptionId;
      const invResp = await stripe.invoices.list(invoiceParams);
      const invoices = Array.isArray(invResp.data) ? invResp.data : [];
      for (const inv of invoices) {
        // Keep only items tied to this project when metadata is present
        if (inv.metadata && inv.metadata.projectId && String(inv.metadata.projectId) !== String(projectId)) continue;
        const discountAmountCents = Array.isArray(inv.total_discount_amounts)
          ? inv.total_discount_amounts.reduce((sum, d) => sum + (d.amount || 0), 0)
          : 0;
        const totalCents = typeof inv.total === 'number' ? inv.total : (typeof inv.amount_due === 'number' ? inv.amount_due : 0);
        const coupon = inv.discount && inv.discount.coupon ? inv.discount.coupon : null;
        transactions.push({
          id: inv.id,
          type: 'invoice',
          ts: inv.created ? new Date(inv.created * 1000).toISOString() : null,
          amount: totalCents / 100,
          discountAmount: discountAmountCents / 100,
          netAmount: (totalCents - discountAmountCents) / 100,
          currency: inv.currency || 'usd',
          status: inv.status || null,
          description: inv.description || (inv.metadata && inv.metadata.description) || '',
          invoiceUrl: inv.hosted_invoice_url || null,
          receiptUrl: inv.invoice_pdf || null,
          subscriptionId: inv.subscription || null,
          promotionCodeId: inv.discount ? inv.discount.promotion_code || null : null,
          coupon: coupon
            ? {
                id: coupon.id,
                name: coupon.name || null,
                percentOff: coupon.percent_off || null,
                amountOff: coupon.amount_off != null ? (coupon.amount_off / 100) : null,
                duration: coupon.duration || null,
              }
            : null,
        });
      }
    }

    if (shouldFetchCharges && customerId) {
      const chargeParams = {
        customer: customerId,
        limit: fetchCount,
        created: Object.keys(created).length ? created : undefined,
      };
      const chargeResp = await stripe.charges.list(chargeParams);
      const charges = Array.isArray(chargeResp.data) ? chargeResp.data : [];
      for (const ch of charges) {
        // Skip charges that already correspond to invoices we captured
        if (ch.invoice) continue;
        // Strict project scoping: only include explicitly project-tagged charges.
        if (!ch.metadata || !ch.metadata.projectId) continue;
        if (String(ch.metadata.projectId) !== String(projectId)) continue;
        transactions.push({
          id: ch.id,
          type: 'charge',
          ts: ch.created ? new Date(ch.created * 1000).toISOString() : null,
          amount: typeof ch.amount === 'number' ? (ch.amount / 100) : null,
          discountAmount: 0,
          netAmount: typeof ch.amount_captured === 'number' ? (ch.amount_captured / 100) : (typeof ch.amount === 'number' ? (ch.amount / 100) : null),
          currency: ch.currency || 'usd',
          status: ch.status || null,
          description: ch.description || (ch.metadata && ch.metadata.description) || '',
          invoiceUrl: null,
          receiptUrl: ch.receipt_url || null,
          subscriptionId: null,
          promotionCodeId: null,
          coupon: null,
        });
      }
    }

    // Sort newest first
    transactions.sort((a, b) => new Date(b.ts || 0) - new Date(a.ts || 0));
    const total = transactions.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const items = transactions.slice((page - 1) * limit, page * limit);

    if (format === 'csv') {
      const headers = ['id', 'type', 'ts', 'amount', 'discount', 'net', 'currency', 'status', 'description', 'coupon', 'promotionCodeId', 'invoiceUrl', 'receiptUrl'];
      const rows = [headers.join(',')];
      for (const t of items) {
        const row = [
          t.id,
          t.type,
          t.ts || '',
          t.amount != null ? t.amount.toFixed(2) : '',
          t.discountAmount != null ? t.discountAmount.toFixed(2) : '',
          t.netAmount != null ? t.netAmount.toFixed(2) : '',
          (t.currency || '').toUpperCase(),
          t.status || '',
          (t.description || '').replace(/,/g, ' '),
          t.coupon && (t.coupon.name || t.coupon.id) || '',
          t.promotionCodeId || '',
          t.invoiceUrl || '',
          t.receiptUrl || '',
        ];
        rows.push(row.join(','));
      }
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="project-${projectId}-transactions-page-${page}.csv"`);
      return res.send(rows.join('\n'));
    }

    return res.json({ items, total, page, limit, totalPages });
  } catch (err) {
    console.error('list project transactions err', err);
    return res.status(500).json({ error: 'Failed to list transactions' });
  }
});

// GET /api/stripe/project/:id/invoices?page=1&limit=10
  router.get('/project/:id/invoices', auth, async (req, res) => {
  try {
    if (!stripe) return res.status(503).json({ error: 'Stripe not configured' });
    const id = req.params.id
    const page = Math.max(1, Number(req.query.page) || 1)
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 10))
    const project = await Project.findById(id)
    if (!project) return res.status(404).json({ error: 'Project not found' })
    if (!canManageBilling(req.user, project)) return res.status(403).json({ error: 'Not authorized to view billing for this project' })

    // Strict project scoping: do not fall back to customer-wide invoices.
    if (!project.stripeSubscriptionId) {
      return res.json({ items: [], total: 0, page, limit, totalPages: 1, warning: 'Project is not linked to a subscription yet.' })
    }

    // List invoices for the subscription; request page*limit and slice (Stripe uses cursor pagination)
    const fetchCount = Math.min(100, page * limit)
    const resp = await stripe.invoices.list({ subscription: project.stripeSubscriptionId, limit: fetchCount })
    let invoices = Array.isArray(resp.data) ? resp.data : []
    // If metadata exists and indicates a different project, exclude it.
    invoices = invoices.filter(inv => !(inv.metadata && inv.metadata.projectId && String(inv.metadata.projectId) !== String(id)))

    const total = invoices.length
    const totalPages = Math.max(1, Math.ceil(total / limit))
    const start = (page - 1) * limit
    const items = invoices.slice(start, start + limit).map(inv => ({
      id: inv.id,
      ts: inv.created ? new Date(inv.created * 1000).toISOString() : null,
      amount_due: inv.amount_due != null ? (inv.amount_due / 100) : null,
      currency: inv.currency || 'usd',
      status: inv.status,
      hosted_invoice_url: inv.hosted_invoice_url,
      description: inv.description || inv.metadata && inv.metadata.description || '',
      subscription: inv.subscription || null,
      metadata: inv.metadata || {}
    }))

    return res.json({ items, total, page, limit, totalPages })
  } catch (err) {
    console.error('list project invoices err', err)
    return res.status(500).json({ error: 'Failed to list invoices' })
  }
})

module.exports = router;
