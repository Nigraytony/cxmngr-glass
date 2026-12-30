/**
 * The Agent chat is private: everyone has their own conversation in a project.
 * Read and prune chat messages through here.
 */

const mongoose = require('mongoose')
const AssistantChatMessage = require('../models/assistantChatMessage')

const MAX_KEPT_MESSAGES = 300 // per person and project
const REPLY_WINDOW_MS = 60 * 60 * 1000

/**
 * Whose are the replies saved before replies had an owner? `messages` is one
 * project's chat, oldest first. A reply goes to the person whose question was
 * open; when several people were waiting it can't be told, and nobody gets it.
 * Returns reply id → user id or null.
 */
function matchReplies(messages) {
  const owners = new Map()
  let open = [] // questions still without a reply: { user, at }
  let mixed = false
  for (const m of messages) {
    const at = new Date(m.createdAt).getTime()
    open = open.filter((q) => at - q.at < REPLY_WINDOW_MS)
    if (!open.length) mixed = false
    if (m.role === 'user') {
      open.push({ user: m.userId ? String(m.userId) : '', at })
      if (open.some((q) => q.user !== open[0].user)) mixed = true
    } else if (m.role === 'assistant') {
      if (m.userId) {
        const i = open.findIndex((q) => q.user === String(m.userId))
        if (i >= 0) open.splice(i, 1)
        continue
      }
      owners.set(String(m._id), !mixed && open.length && open[0].user ? open[0].user : null)
      open.shift()
    }
  }
  return owners
}

/** Give old replies to their owners. Can go once none are left (kept 90 days, so from April 2027). */
async function claimOldReplies(projectId) {
  const old = { projectId, role: 'assistant', userId: null, unclaimed: { $ne: true } }
  if (!await AssistantChatMessage.exists(old)) return
  const messages = await AssistantChatMessage.find({ projectId }).select('role userId createdAt').sort({ createdAt: 1, _id: 1 }).lean()
  const updates = [...matchReplies(messages)].map(([id, user]) => ({
    updateOne: {
      filter: { _id: new mongoose.Types.ObjectId(id), userId: null },
      update: { $set: user ? { userId: new mongoose.Types.ObjectId(user) } : { unclaimed: true } },
    },
  }))
  if (updates.length) await AssistantChatMessage.bulkWrite(updates, { ordered: false })
}

/** A person's latest messages in a project, newest first. `extra` narrows the query. */
async function latestMessages({ projectId, userId, limit, extra = {} }) {
  if (!userId) return []
  await claimOldReplies(projectId)
  return AssistantChatMessage.find({ ...extra, projectId, userId }).sort({ createdAt: -1 }).limit(limit).lean()
}

async function pruneMessages({ projectId, userId }) {
  const count = await AssistantChatMessage.countDocuments({ projectId, userId })
  if (count <= MAX_KEPT_MESSAGES) return
  const oldest = await AssistantChatMessage.find({ projectId, userId }).sort({ createdAt: 1 }).limit(count - MAX_KEPT_MESSAGES).select('_id').lean()
  await AssistantChatMessage.deleteMany({ _id: { $in: oldest.map((m) => m._id) } })
}

module.exports = { MAX_KEPT_MESSAGES, matchReplies, claimOldReplies, latestMessages, pruneMessages }
