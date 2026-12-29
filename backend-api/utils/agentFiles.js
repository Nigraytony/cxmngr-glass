/**
 * Files attached in the Agent chat, kept for a week so that the Agent still has
 * them when the person answers its question, or when a job changes server.
 */

const AgentFile = require('../models/agentFile')

const PART_BYTES = 1024 * 1024

function blockData(block) {
  return block.type === 'text' ? Buffer.from(block.text, 'utf8') : Buffer.from(block.source.data, 'base64')
}

function toBlock(first, data) {
  if (first.kind === 'text') return { type: 'text', text: data.toString('utf8') }
  return {
    type: first.kind,
    source: { type: 'base64', media_type: first.mediaType, data: data.toString('base64') },
    ...(first.filename ? { filename: first.filename } : {}),
  }
}

async function saveFiles({ projectId, userId, messageId, blocks }) {
  for (const [file, block] of blocks.entries()) {
    const data = blockData(block)
    const parts = Math.max(1, Math.ceil(data.length / PART_BYTES))
    for (let part = 0; part < parts; part++) {
      // eslint-disable-next-line no-await-in-loop
      await AgentFile.create({
        projectId,
        userId,
        messageId,
        file,
        part,
        parts,
        kind: block.type,
        mediaType: (block.source && block.source.media_type) || '',
        filename: block.filename || '',
        data: data.subarray(part * PART_BYTES, (part + 1) * PART_BYTES),
      })
    }
  }
}

/** The files of one message, as content blocks. Empty when any of them is gone. */
async function loadFiles(messageId) {
  const rows = await AgentFile.find({ messageId })
  const files = new Map()
  for (const row of rows) {
    if (!files.has(row.file)) files.set(row.file, [])
    files.get(row.file).push(row)
  }
  const blocks = []
  for (const [, parts] of [...files].sort((a, b) => a[0] - b[0])) {
    if (parts.length !== parts[0].parts) return []
    parts.sort((a, b) => a.part - b.part)
    blocks.push(toBlock(parts[0], Buffer.concat(parts.map((p) => p.data))))
  }
  return blocks
}

/**
 * The files this person attached last, if that was in one of `messageIds`
 * (newest first): { messageId, blocks } or null.
 */
async function loadLatestFiles({ projectId, userId, messageIds }) {
  if (!userId || !messageIds.length) return null
  const kept = new Set((await AgentFile.distinct('messageId', { projectId, userId, messageId: { $in: messageIds } })).map(String))
  const messageId = messageIds.map(String).find((id) => kept.has(id))
  if (!messageId) return null
  const blocks = await loadFiles(messageId)
  return blocks.length ? { messageId, blocks } : null
}

function forgetFiles({ projectId, userId }) {
  return AgentFile.deleteMany({ projectId, userId })
}

module.exports = { saveFiles, loadFiles, loadLatestFiles, forgetFiles }
