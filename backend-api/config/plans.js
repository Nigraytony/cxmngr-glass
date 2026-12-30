// Central plan definitions for feature gating and UI.
// priceId values can be wired to Stripe price IDs via env vars.
// `ai` is on every plan: each project brings its own AI key.
// `includedAi`: may use Cxma's own AI key each month (utils/aiAllowance.js).
// Basic leaves out Tasks and Systems; above that, plans differ in size.
// The website keeps a copy of `features` in src/utils/planAccess.ts.
const priceBasic = process.env.STRIPE_PRICE_BASIC || 'price_basic'
const priceStandard = process.env.STRIPE_PRICE_STANDARD || 'price_standard'
const pricePremium = process.env.STRIPE_PRICE_PREMIUM || 'price_premium'

module.exports = [
  {
    key: 'basic',
    name: 'Basic',
    label: 'Basic — $69/mo',
    priceId: priceBasic,
    features: {
      issues: true,
      equipment: true,
       systems: false,
      spaces: true,
      templates: true,
      documents: true,
      activities: true,
      tasks: false,
      ai: true,
    },
    limits: {
      team: 10,
      issues: 250,
      equipment: 100,
       systems: 0,
      spaces: 50,
      templates: 100000,
      activities: 100,
      tasks: 0,
    },
    summary: 'The core commissioning tools for a small project.',
  },
  {
    key: 'standard',
    name: 'Standard',
    label: 'Standard — $99/mo',
    priceId: priceStandard,
    features: {
      issues: true,
      equipment: true,
       systems: true,
      spaces: true,
      templates: true,
      documents: true,
      activities: true,
      tasks: true,
      ai: true,
    },
    limits: {
      team: 25,
      issues: 1000,
      equipment: 500,
       systems: 100000,
      spaces: 100,
      templates: 100000,
      activities: 500,
      tasks: 100000,
    },
    summary: 'Every tool, with room for most projects.',
  },
  {
    key: 'premium',
    name: 'Premium',
    label: 'Premium — $149/mo',
    priceId: pricePremium,
    includedAi: true,
    features: {
      issues: true,
      equipment: true,
       systems: true,
      spaces: true,
      templates: true,
      documents: true,
      activities: true,
      tasks: true,
      ai: true,
    },
    limits: {
      team: 200,
      issues: 100000,
      equipment: 100000,
       systems: 100000,
      spaces: 100000,
      templates: 100000,
      activities: 100000,
      tasks: 100000,
    },
    summary: 'Every tool, for the largest projects and teams.',
  },
]
