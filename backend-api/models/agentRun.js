const mongoose = require('mongoose')
const { toolResultsType, planType } = require('./assistantChatMessage')

/**
 * One Agent job. It runs in the background (utils/agentRuns.js), so it outlives
 * the request that started it; the chat reads its progress from here.
 */
const agentRunSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  status: { type: String, enum: ['running', 'done', 'stopped', 'failed'], default: 'running' },
  // Project id while running, own id afterwards. Unique, so a project has at
  // most one running job.
  slot: { type: String, required: true, unique: true },

  // The server working on it. Another server takes over once the lease lapses.
  worker: { type: String, default: '' },
  leaseUntil: { type: Date, required: true },
  attempts: { type: Number, default: 1 },
  stopRequested: { type: Boolean, default: false },

  request: { type: String, required: true },
  // Uploaded files are only held in memory, so such a run can't change server.
  hasFiles: { type: Boolean, default: false },
  userMessageId: { type: mongoose.Schema.Types.ObjectId, required: true },
  replyId: { type: mongoose.Schema.Types.ObjectId, required: true },

  // Progress. rev goes up with every change the chat should see.
  rev: { type: Number, default: 1 },
  statusText: { type: String, default: '' },
  plan: planType,
  steps: toolResultsType,
  message: { type: String, default: '' },
  // Model calls and tokens used; input includes cached.
  usage: {
    calls: { type: Number, default: 0 },
    input: { type: Number, default: 0 },
    cached: { type: Number, default: 0 },
    output: { type: Number, default: 0 },
  },

  // The reply itself is kept in AssistantChatMessage.
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 7 },
}, { versionKey: false })

agentRunSchema.index({ status: 1, leaseUntil: 1 })

module.exports = mongoose.model('AgentRun', agentRunSchema)
