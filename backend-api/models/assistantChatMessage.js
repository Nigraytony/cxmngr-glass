const mongoose = require('mongoose')

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v))
}

// Compact ledger of tools that actually ran during an assistant turn. Only
// the fields needed to ground future replays (which records were really
// created/updated/deleted) — NOT the full records, to keep history small.
// Replayed back into context so the model can't imitate a past "✅ created"
// prose turn that had no backing tool calls. See utils/agentRuns.js.
const toolResultsType = {
  type: [{
    _id: false,
    tool: { type: String, default: '' },
    name: { type: String, default: '' },
    // Record id the tool created/changed, so "now add tests to that AHU"
    // on the next turn can find it.
    id: { type: String, default: '' },
    success: { type: Boolean, default: false },
    error: { type: String, default: '' },
    // What the chat shows for the step (see utils/agentSteps.js).
    recordType: { type: String, default: '' },
    detail: { type: String, default: '' },
    count: { type: Number, default: null },
    targets: { type: [{ _id: false, id: String, name: String }], default: undefined },
  }],
  default: undefined,
}

const planType = {
  type: [{ _id: false, title: { type: String, default: '' }, status: { type: String, default: 'pending' } }],
  default: undefined,
}

const assistantChatMessageSchema = new mongoose.Schema(
  {
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
    // Whose conversation it is in, for replies too. Only they may read it.
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false, default: null, index: true },
    // An old reply whose owner can't be told (utils/agentChats.js).
    unclaimed: { type: Boolean, default: undefined },
    role: {
      type: String,
      required: true,
      enum: ['user', 'assistant', 'system'],
      set: (v) => asString(v).trim().toLowerCase(),
    },
    content: { type: String, required: true, trim: true },
    toolResults: toolResultsType,
    // The job's checklist, when it had one.
    plan: planType,
    createdAt: {
      type: Date,
      default: Date.now,
      expires: 60 * 60 * 24 * 90, // 90 days retention (TTL implies index)
    },
  },
  { versionKey: false }
)

assistantChatMessageSchema.index({ projectId: 1, createdAt: -1 })
assistantChatMessageSchema.index({ projectId: 1, userId: 1, createdAt: -1 })

module.exports = mongoose.model('AssistantChatMessage', assistantChatMessageSchema)
module.exports.toolResultsType = toolResultsType
module.exports.planType = planType

