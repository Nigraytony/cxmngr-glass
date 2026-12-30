const mongoose = require('mongoose')

/**
 * What the AI included in a plan (Cxma's own key) has cost in one month.
 * _id is "<YYYY-MM>:<project id>", or "<YYYY-MM>:all" for every project together.
 */
const aiUsageSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  // Millionths of a US dollar.
  cost: { type: Number, default: 0 },
  calls: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now },
}, { versionKey: false })

module.exports = mongoose.model('AiUsage', aiUsageSchema)
