/**
 * The checklist the Agent keeps for a longer job. The model writes it with the
 * update_plan tool; the chat shows it while the job runs.
 */

const MAX_PLAN_STEPS = 30
const STATUSES = ['pending', 'in_progress', 'done']

const PLAN_TOOL = {
  name: 'update_plan',
  description: 'Show the user a checklist of the work and its progress. Send the whole list each time; it replaces the previous one. Call it together with your other tool calls, not on its own.',
  input_schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        description: `The steps in order (at most ${MAX_PLAN_STEPS})`,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short and specific, e.g. "Create 12 VAV boxes"' },
            status: { type: 'string', enum: STATUSES },
          },
          required: ['title', 'status'],
        },
      },
    },
    required: ['steps'],
  },
}

function normalizePlan(input) {
  const steps = input && Array.isArray(input.steps) ? input.steps : []
  return steps
    .map((s) => ({
      title: String((s && s.title) || '').trim().slice(0, 160),
      status: STATUSES.includes(s && s.status) ? s.status : 'pending',
    }))
    .filter((s) => s.title)
    .slice(0, MAX_PLAN_STEPS)
}

function unfinishedSteps(plan) {
  return (plan || []).filter((s) => s.status !== 'done')
}

function planAsText(plan) {
  return (plan || []).map((s) => `[${s.status === 'done' ? 'done' : 'not done'}] ${s.title}`).join('; ')
}

module.exports = { PLAN_TOOL, normalizePlan, unfinishedSteps, planAsText }
