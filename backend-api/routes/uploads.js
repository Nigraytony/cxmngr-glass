// Attachments kept on this server's own disk, from before files moved to the
// project's Documents. The whole project team may view them, like documents.
const path = require('path')
const express = require('express')
const { auth } = require('../middleware/auth')
const { isObjectId } = require('../middleware/validate')
const { isProjectMember } = require('../utils/projectMembership')
const Project = require('../models/project')

const ROOT = path.join(__dirname, '..', 'uploads')
// Folder → the record that owns its files
const OWNERS = {
  activities: { model: require('../models/activity'), project: 'projectId' },
  equipment: { model: require('../models/equipment'), project: 'projectId' },
  issues: { model: require('../models/issue'), project: 'projectId' },
  spaces: { model: require('../models/space'), project: 'project' },
  templates: { model: require('../models/template'), project: 'projectId' },
}

const router = express.Router()

router.get('/:kind/:id/:file', auth, async (req, res) => {
  const notFound = () => res.status(404).send({ error: 'File not found' })
  try {
    const { kind, id, file } = req.params
    const owner = Object.prototype.hasOwnProperty.call(OWNERS, kind) ? OWNERS[kind] : null
    if (!owner || !isObjectId(id) || !/^[\w-][\w.-]*$/.test(file)) return notFound()
    const record = await owner.model.findById(id).select(owner.project).lean()
    const project = record && await Project.findById(record[owner.project]).select('team users').lean()
    if (!project || !isProjectMember(project, req.user)) return notFound()
    res.setHeader('Cache-Control', 'private, no-store')
    return res.sendFile(file, { root: path.join(ROOT, kind, id), cacheControl: false }, (err) => {
      if (err && !res.headersSent) notFound()
    })
  } catch (err) {
    console.error('[uploads] read error', err && (err.stack || err.message || err))
    return res.status(500).send({ error: 'Failed to load file' })
  }
})

router.use((_req, res) => res.status(404).send({ error: 'File not found' }))

module.exports = router
