const mongoose = require('mongoose');

const projectSchema = new mongoose.Schema({
  name: { type: String, required: true }, // was title
  number: { type: String },
  po_number: { type: String }, // was ponumber
  project_type: { type: String }, // was projectType
  industry: { type: String },
  client: { type: String, required: true },
  location: { type: String },
  building_type: { type: String },
  description: { type: String },
  settings: [{ type: String }],
  // Report-wide project preferences (Issue report redesign Step 2):
  //   companyShortNames: { "Full Company Name": "Short" } — compact display
  //   issueDistribution: [{ name, company }] — the standard issue CC list
  reportSettings: { type: mongoose.Schema.Types.Mixed, default: {} },
  photos: [{ type: String }],
  documents: [{ type: String }],
  team: [{
    _id: mongoose.Schema.Types.ObjectId,
    firstName: String,
    lastName: String,
    email: String,
    company: String,
    role: String,
    // member status: 'invited', 'active', 'declined', etc.
    status: { type: String },
    // Explicit per-member permissions copied from project role templates or set manually
    permissions: [{ type: String }],
    // Optional timestamps per team member for auditing
    updatedAt: { type: Date },
  }],
  commissioning_agent: {
    firstName: String,
    lastName: String,
    email: String,
    company: String,
    role: String,
    // Optional logo for the commissioning agent (stored like user avatar: URL or data URI)
    logo: { type: String },
    // Optional phone number for the commissioning agent contact
    phone: { type: String },
    // LEED v5 EAp Fundamental Cx requires the CxP to be designated "by the
    // end of the design development phase" with documented experience on at
    // least two projects of equal or larger scope. Capture both here so the
    // Final Report can prove FCx eligibility without manual paperwork.
    qualifications: { type: String, default: '' },
    designatedDate: { type: Date, default: null },
  },
  logo: { type: String },
  meta: [{ type: String }],
  tags: [{ type: String }],
  startDate: { type: Date },
  endDate: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  activities: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Activity' }],
  issues: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Issue' }],
  // Per-project atomic issue counter. Incremented when creating issues to assign sequential numbers.
  lastIssueNumber: { type: Number, default: 0 },
  // Advisory lock for offline checkout (Phase 1, decision D1). When a device
  // checks the project out to work offline, it is reserved here so a second
  // device can't also check it out. Cleared on check-in. `grantId` ties an
  // issued offline grant to this lock, so checking in revokes the grant.
  offlineCheckout: {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    deviceId: { type: String, default: null },
    grantId: { type: String, default: null },
    checkedOutAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
  },
  equipment: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Equipment' }],
  templates: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Template' }],
  tasks: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Task' }],
  spaces: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Space' }],
  users: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // Project-scoped role templates for RBAC (Phase A)
  // Each template is a lightweight object defining a name and permission strings
  roleTemplates: [{
    _id: { type: mongoose.Schema.Types.ObjectId, auto: true },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    permissions: [{ type: String }],
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  }],
  // Per-project list of allowed team roles (labels) for member assignment/invites.
  // If unset, the UI falls back to the global default list in src/lists.js.
  teamRoleOptions: [{ type: String }],
  // Project-level audit logs (flexible schema)
  logs: { type: [mongoose.Schema.Types.Mixed], default: undefined, select: false }, // only the logs routes load these
  // Active flag for project (soft delete / enable/disable)
  isActive: { type: Boolean, default: true },
  // Support soft-delete and a simple status enum for frontend display
  deleted: { type: Boolean, default: false },
  status: { type: String, enum: ['Active', 'Deleted', 'Inactive', 'Archived', 'Pending'], default: 'Active' },
  // Archive/restore lifecycle for admin-friendly retention + recovery
  archivedAt: { type: Date, default: null },
  archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  restoredAt: { type: Date, default: null },
  restoredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // When set, the project (and project-scoped data) may be purged after this timestamp.
  purgeAt: { type: Date, default: null },
  // Stripe billing fields (per-project subscription)
  // Billing admin controls subscription for this project; defaults to project owner/admin.
  billingAdminUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  billingAdminSetBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  billingAdminSetAt: { type: Date, default: null },
  stripeSubscriptionId: { type: String, default: null },
  stripePriceId: { type: String, default: null },
  stripeSubscriptionStatus: { type: String, default: null },
  stripeCurrentPeriodEnd: { type: Date, default: null },
  stripeCancelAtPeriodEnd: { type: Boolean, default: false },
  stripeCanceledAt: { type: Date, default: null },
  // Dunning indicators to surface failed payments and actions needed
  stripeIsPastDue: { type: Boolean, default: false },
  stripeLastPaymentStatus: { type: String, default: null },
  stripeLastInvoiceId: { type: String, default: null },
  stripeLastInvoiceStatus: { type: String, default: null },
  // Snapshot of the default payment method on the billing customer for quick display.
  stripeDefaultPaymentMethod: {
    id: { type: String },
    brand: { type: String },
    last4: { type: String },
    exp_month: { type: Number },
    exp_year: { type: Number },
    funding: { type: String },
    cardholder: { type: String },
  },
  // Trial tracking: record when the project's trial started so we don't re-grant
  // the full trial window on subsequent subscription attempts.
  trialStartedAt: { type: Date, default: null, immutable: true },
  // New explicit trial flags to lock a single trial per project
  trialStarted: { type: Boolean, default: false },
  trialStart: { type: Date, default: null },
  trialEnd: { type: Date, default: null },
  // Plan/tier metadata to drive feature gating
  subscriptionTier: { type: String, default: 'basic', enum: ['basic', 'standard', 'premium'] },
  subscriptionFeatures: { type: mongoose.Schema.Types.Mixed, default: null },
  // ---------------------------------------------------------------------
  // Commissioning scope / LEED target
  //
  // These drive the Final Report's "Cx Scope of Work" section and the
  // LEED-aware boilerplate templates. They live on Project (not on the
  // FinalReport) so they're stable across multiple reports (interim,
  // final, post-occupancy) and so other features (Cx Plan generator,
  // OPR Workshop, etc.) can read them too.
  //
  // `leedTarget` is null for non-LEED projects; the report just omits
  // LEED-specific language in that case.
  // ---------------------------------------------------------------------
  leedTarget: {
    type: String,
    enum: ['none', 'v4', 'v4.1', 'v5', 'other', null],
    default: null,
  },
  leedCertificationLevel: {
    type: String,
    enum: ['certified', 'silver', 'gold', 'platinum', null],
    default: null,
  },
  cxScope: {
    fundamentalCx: { type: Boolean, default: true },
    enhancedCxMep: { type: Boolean, default: false },
    enhancedCxEnvelope: { type: Boolean, default: false },
    mbcxBasic: { type: Boolean, default: false },
    mbcxEnhanced: { type: Boolean, default: false },
    envelopeCx: { type: Boolean, default: false },
    ongoingCx: { type: Boolean, default: false },
  },
  // One-time paid add-ons (project-scoped)
  addons: {
    oprWorkshop: {
      enabled: { type: Boolean, default: false },
      purchasedAt: { type: Date, default: null },
      stripeCheckoutSessionId: { type: String, default: null },
      stripePaymentIntentId: { type: String, default: null },
    },
  },
  // Per-project Tasks-analytics chart visibility. Lets the CxA/Admin decide
  // which charts show on the Tasks list page AND in the Tasks PDF report.
  // The financial charts (totalCostKpi, costByPhase, topCostTasks) default
  // OFF so financial numbers don't leak to team members without explicit
  // opt-in. Schema docs to add: when adding a new chart, declare its toggle
  // here AND wire it into src/components/charts/TasksListCharts.vue.
  taskAnalyticsConfig: {
    statusDonut:           { type: Boolean, default: true  },  // status pie
    completionBar:         { type: Boolean, default: true  },  // 0/25/50/75/100% buckets
    tasksByPhase:          { type: Boolean, default: true  },  // count bar (new)
    completedByPhase:      { type: Boolean, default: true  },  // new — Completed slice
    linkedActivityByPhase: { type: Boolean, default: true  },  // new — has activityId
    totalCostKpi:          { type: Boolean, default: false },  // $ KPI tile
    costByPhase:           { type: Boolean, default: false },  // $ line on phase chart
    topCostTasks:          { type: Boolean, default: false },  // $ horizontal bar
  },
  // Optional per-project AI configuration (Bring-your-own key).
  // Secrets are stored encrypted and excluded from default query projections.
  ai: {
    enabled: { type: Boolean, default: false },
    provider: { type: String, default: 'openai' },
    // Empty means the provider's default (utils/ai).
    model: { type: String, default: '' },
    hasKey: { type: Boolean, default: false },
    // Use the AI included in the plan instead of the project's own key.
    useIncluded: { type: Boolean, default: false },
    // Provider the saved key is for, so it is never sent to another vendor.
    keyProvider: { type: String, default: '' },
    apiKey: {
      enc: { type: String, select: false, default: '' },
      iv: { type: String, select: false, default: '' },
      tag: { type: String, select: false, default: '' },
    },
    lastVerifiedAt: { type: Date, default: null },
    updatedAt: { type: Date, default: null },
  },
});

// Keep updatedAt current and normalize embedded emails on save
projectSchema.pre('save', function (next) {
  try {
    // normalize team emails
    if (Array.isArray(this.team)) {
      for (const m of this.team) {
        if (m && m.email) m.email = String(m.email).trim().toLowerCase()
      }
    }
    if (this.commissioning_agent && this.commissioning_agent.email) {
      this.commissioning_agent.email = String(this.commissioning_agent.email).trim().toLowerCase()
    }
    this.updatedAt = new Date()
    // Normalize status casing: accept case-insensitive inputs and store canonical enum value
    try {
      const allowedStatuses = ['Active', 'Deleted', 'Inactive', 'Archived', 'Pending']
      if (this.status && typeof this.status === 'string') {
        const found = allowedStatuses.find(s => s.toLowerCase() === String(this.status).toLowerCase())
        if (found) this.status = found
      }
    } catch (e) {
      // ignore normalization errors
    }
    // Keep deleted + status in sync for the soft-delete lifecycle only.
    // NOTE: `status` is an operational label, intentionally INDEPENDENT of the
    // billing gate (`isActive`, driven by Stripe). Do NOT derive status from
    // isActive here — doing so caused stale "Inactive" labels when webhooks
    // reactivated isActive but left status untouched. A blank status simply
    // defaults to 'Active' (matching the schema default).
    try {
      if (this.deleted) {
        this.status = 'Deleted'
        this.isActive = false
      } else if (this.status === 'Deleted') {
        this.deleted = true
        this.isActive = false
      } else if (!this.status) {
        this.status = 'Active'
      }
    } catch (e) {
      // ignore
    }
  } catch (e) {
    // best-effort
  }
  next()
})

// Normalize status on update queries (findOneAndUpdate, updateOne, updateMany, update)
function _normalizeStatusForUpdate(update) {
  try {
    if (!update) return
    const allowedStatuses = ['Active', 'Deleted', 'Inactive', 'Archived', 'Pending']
    const apply = (val) => {
      if (val && typeof val === 'string') {
        const found = allowedStatuses.find(s => s.toLowerCase() === String(val).toLowerCase())
        if (found) return found
      }
      return val
    }
    if (update.$set && Object.prototype.hasOwnProperty.call(update.$set, 'status')) {
      update.$set.status = apply(update.$set.status)
    } else if (Object.prototype.hasOwnProperty.call(update, 'status')) {
      update.status = apply(update.status)
    }
    if (update.$setOnInsert && Object.prototype.hasOwnProperty.call(update.$setOnInsert, 'status')) {
      update.$setOnInsert.status = apply(update.$setOnInsert.status)
    }
  } catch (e) {
    // best-effort normalization; ignore errors
  }
}

projectSchema.pre('findOneAndUpdate', function (next) {
  try {
    _normalizeStatusForUpdate(this.getUpdate())
  } catch (e) {}
  next()
})

projectSchema.pre('updateOne', function (next) {
  try {
    _normalizeStatusForUpdate(this.getUpdate())
  } catch (e) {}
  next()
})

projectSchema.pre('updateMany', function (next) {
  try {
    _normalizeStatusForUpdate(this.getUpdate())
  } catch (e) {}
  next()
})

projectSchema.pre('update', function (next) {
  try {
    _normalizeStatusForUpdate(this.getUpdate())
  } catch (e) {}
  next()
})

// Useful indexes
projectSchema.index({ name: 1 })
projectSchema.index({ client: 1 })
projectSchema.index({ billingAdminUserId: 1 })
projectSchema.index({ stripeSubscriptionId: 1 })

const Project = mongoose.model('Project', projectSchema);

module.exports = Project;
