const mongoose = require('mongoose')

/**
 * One piece of a file attached in the Agent chat (utils/agentFiles.js). Files
 * are cut up because some MongoDB hosts limit a document to 2 MB.
 */
const agentFileSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  messageId: { type: mongoose.Schema.Types.ObjectId, required: true },
  // Position of the file in the message, and of this piece in the file.
  file: { type: Number, required: true },
  part: { type: Number, required: true },
  parts: { type: Number, required: true },
  kind: { type: String, enum: ['document', 'image', 'text'], required: true },
  mediaType: { type: String, default: '' },
  filename: { type: String, default: '' },
  data: { type: Buffer, required: true },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 7 },
}, { versionKey: false })

agentFileSchema.index({ messageId: 1 })
agentFileSchema.index({ projectId: 1 })

module.exports = mongoose.model('AgentFile', agentFileSchema)
