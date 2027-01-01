const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const sanitizeHtml = require('sanitize-html');

const System = require('../models/system');
const { auth } = require('../middleware/auth');
const { requirePermission, hasPermission } = require('../middleware/rbac');
const runMiddleware = require('../middleware/runMiddleware');
const { checklistWriteProblem, hasAssignedChecklist, mergeAssignedAnswers } = require('../utils/checklistAccess');
const Project = require('../models/project');
const { requireActiveProject } = require('../middleware/subscription');
const { requireFeature, enforceLimit } = require('../middleware/planGuard');
const { requireBodyField, requireObjectIdBody, requireObjectIdParam, isObjectId } = require('../middleware/validate');
const { checklistProgress } = require('../utils/checklistProgress');
const { cascadeSystem } = require('../utils/cascadeDelete');
const { deleteEntityMedia } = require('../utils/entityMedia');
const { readExplicitVersion, applyOptimisticUpdate, sendConflict } = require('../utils/optimisticLock');
const { applyClientId } = require('../utils/clientId');
const { contentFilter } = require('../utils/recordContent');
const { logCreated, logUpdated, logDeleted, logMany, readLogs } = require('../utils/recordLog');

function asStr(v, { maxLen = 2000 } = {}) {
  if (v === undefined || v === null) return '';
  const s = String(v);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function pickSystemPayload(source) {
  const body = source || {};
  const out = {};
  const allowed = [
    'projectId',
    'tag',
    'name',
    'type',
    'description',
    'parentSystem',
    'equipmentIds',
    'issueIds',
    'oprItemIds',
    'checklists',
    'functionalTests',
    'fptSignatures',
    'tags',
    'attributes',
    'metadata',
  ];
  for (const k of allowed) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  return out;
}

function normalizeStringArray(value, { maxItemLen = 80, maxItems = 200 } = {}) {
  if (value === undefined) return undefined;
  let v = value;
  if (typeof v === 'string') {
    // support comma-separated strings
    v = v.split(',');
  }
  if (!Array.isArray(v)) return null;
  const out = [];
  const seen = new Set();
  for (const raw of v) {
    const s = asStr(raw, { maxLen: maxItemLen }).trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeAttrPairs(value, { maxItems = 200, maxKeyLen = 120, maxValueLen = 500 } = {}) {
  if (value === undefined) return undefined;
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const row of v) {
    if (!row) continue;
    const key = asStr(row.key ?? row.title ?? '', { maxLen: maxKeyLen }).trim();
    if (!key) continue;
    const val = asStr(row.value ?? '', { maxLen: maxValueLen }).trim();
    out.push({ key, value: val });
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeObjectIdArray(value, { maxItems = 500 } = {}) {
  if (value === undefined) return undefined;
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!Array.isArray(v)) return null;
  const out = [];
  const seen = new Set();
  for (const raw of v) {
    const s = String((raw && (raw._id || raw.id)) || raw || '').trim();
    if (!s) continue;
    if (!isObjectId(s)) return null;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(new mongoose.Types.ObjectId(s));
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeMixedJsonArray(value) {
  if (value === undefined) return undefined;
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!Array.isArray(v)) return null;
  return v;
}

function normalizeImportSystems(rows) {
  const list = Array.isArray(rows) ? rows : null;
  if (!list) return { ok: false, error: 'systems must be an array' };
  if (list.length > 5000) return { ok: false, error: 'Too many systems (max 5000)' };

  const out = [];
  const errors = [];

  for (let i = 0; i < list.length; i++) {
    const r = list[i] || {};
    const tag = asStr(r.tag, { maxLen: 80 }).trim();
    const name = asStr(r.name, { maxLen: 160 }).trim();
    const type = asStr(r.type, { maxLen: 120 }).trim();
    const description = r.description !== undefined
      ? sanitizeHtml(asStr(r.description), { allowedTags: [], allowedAttributes: {} }).trim()
      : undefined;
    const parentTag = asStr(r.parentTag, { maxLen: 80 }).trim();

    if (!tag) {
      errors.push({ row: i + 2, field: 'tag', error: 'tag is required' });
      continue;
    }
    if (!name) {
      errors.push({ row: i + 2, field: 'name', error: 'name is required' });
      continue;
    }

    let tags;
    if (r.tags !== undefined) {
      const normalized = normalizeStringArray(r.tags, { maxItemLen: 80, maxItems: 200 });
      if (normalized === null) {
        errors.push({ row: i + 2, field: 'tags', error: 'Invalid tags' });
        continue;
      }
      tags = normalized;
    }

    let attributes;
    if (r.attributes !== undefined) {
      const normalized = normalizeAttrPairs(r.attributes);
      if (normalized === null) {
        errors.push({ row: i + 2, field: 'attributes', error: 'Invalid attributes' });
        continue;
      }
      attributes = normalized;
    }

    out.push({ tag, name, type, description, parentTag, tags, attributes });
  }

  if (errors.length) {
    return { ok: false, error: 'Invalid rows', errors, systems: out };
  }
  return { ok: true, systems: out };
}

async function loadSystemProjectId(req, res, next) {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ error: 'id is required' });
    if (!isObjectId(id)) return res.status(400).json({ error: 'Invalid id' });

    const sys = await System.findById(id).select('projectId').lean();
    if (!sys) return res.status(404).json({ error: 'System not found' });

    req.body = req.body || {};
    req.body.projectId = sys.projectId;
    return next();
  } catch (err) {
    console.error('[systems] load projectId error', err && (err.stack || err.message || err));
    return res.status(500).json({ error: 'Failed to resolve system project' });
  }
}

/** A system as this person may see it. */
async function systemFor(user, system) {
  const project = await Project.findById(system.projectId).select('team').lean();
  return (await contentFilter(user, project, 'systems'))(system);
}

// List systems for a project
router.get(
  '/project/:projectId',
  auth,
  requireObjectIdParam('projectId'),
  requireFeature('systems'),
  requirePermission('systems.read', { projectParam: 'projectId' }),
  async (req, res) => {
    try {
      const projectId = new mongoose.Types.ObjectId(String(req.params.projectId));
      const q = asStr(req.query.q || '', { maxLen: 128 }).trim();

      const filter = { projectId };
      if (q) {
        const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        filter.$or = [
          { name: { $regex: rx } },
          { tag: { $regex: rx } },
          { type: { $regex: rx } },
        ];
      }
      if (req.query.parentSystem !== undefined) {
        const raw = String(req.query.parentSystem || '').trim();
        if (!raw) {
          filter.parentSystem = null;
        } else if (!isObjectId(raw)) {
          return res.status(400).json({ error: 'Invalid parentSystem' });
        } else {
          filter.parentSystem = new mongoose.Types.ObjectId(raw);
        }
      }

      const items = await System.find(filter)
        .sort({ updatedAt: -1, _id: -1 })
        .lean();

      const project = await Project.findById(projectId).select('team').lean();
      return res.status(200).json(items.map(await contentFilter(req.user, project, 'systems')));
    } catch (err) {
      console.error('[systems] list error', err && (err.stack || err.message || err));
      return res.status(500).json({ error: 'Failed to load systems' });
    }
  }
);

// How far along the checklists of a project's systems are
router.get(
  '/project/:projectId/checklist-progress',
  auth,
  requireObjectIdParam('projectId'),
  requireFeature('systems'),
  requirePermission('systems.read', { projectParam: 'projectId' }),
  async (req, res) => {
    try {
      return res.status(200).json(await checklistProgress(System, new mongoose.Types.ObjectId(String(req.params.projectId))));
    } catch (err) {
      console.error('[systems] checklist progress error', err && (err.stack || err.message || err));
      return res.status(500).json({ error: 'Failed to load checklist progress' });
    }
  }
);

// Read one system
router.get(
  '/:id',
  auth,
  requireObjectIdParam('id'),
  loadSystemProjectId,
  requireFeature('systems'),
  requirePermission('systems.read', { projectParam: 'projectId' }),
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const sys = await System.findById(id).lean();
      if (!sys) return res.status(404).json({ error: 'System not found' });
      return res.status(200).json(await systemFor(req.user, sys));
    } catch (err) {
      console.error('[systems] get error', err && (err.stack || err.message || err));
      return res.status(500).json({ error: 'Failed to load system' });
    }
  }
);

// What happened to a system
router.get(
  '/:id/logs',
  auth,
  requireObjectIdParam('id'),
  loadSystemProjectId,
  requireFeature('systems'),
  requirePermission('systems.read', { projectParam: 'projectId' }),
  readLogs('systems')
);

// Create
router.post(
  '/',
  auth,
  requireBodyField('projectId'),
  requireObjectIdBody('projectId'),
  requirePermission('systems.create', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('systems'),
  enforceLimit('systems', async (projectId) => System.countDocuments({ projectId })),
  async (req, res) => {
    try {
      const payload = pickSystemPayload(req.body);

      payload.tag = asStr(payload.tag, { maxLen: 80 }).trim();
      payload.name = asStr(payload.name, { maxLen: 160 }).trim();
      payload.type = asStr(payload.type, { maxLen: 120 }).trim();

      if (!payload.name) return res.status(400).json({ error: 'name is required' });

      if (payload.description !== undefined) {
        payload.description = sanitizeHtml(asStr(payload.description), { allowedTags: [], allowedAttributes: {} }).trim();
      }

      if (payload.tags !== undefined) {
        const normalized = normalizeStringArray(payload.tags, { maxItemLen: 80, maxItems: 200 });
        if (normalized === null) return res.status(400).json({ error: 'Invalid tags' });
        payload.tags = normalized;
      }
      if (payload.attributes !== undefined) {
        const normalized = normalizeAttrPairs(payload.attributes);
        if (normalized === null) return res.status(400).json({ error: 'Invalid attributes' });
        payload.attributes = normalized;
      }
      if (payload.oprItemIds !== undefined) {
        const normalized = normalizeObjectIdArray(payload.oprItemIds);
        if (normalized === null) return res.status(400).json({ error: 'Invalid oprItemIds' });
        payload.oprItemIds = normalized;
      }

      if (payload.parentSystem !== undefined && payload.parentSystem !== null && payload.parentSystem !== '') {
        const ps = String(payload.parentSystem).trim();
        if (!isObjectId(ps)) return res.status(400).json({ error: 'Invalid parentSystem' });
        payload.parentSystem = new mongoose.Types.ObjectId(ps);
      } else {
        payload.parentSystem = null;
      }

      // A record made offline brings its own id, and may be sent more than once.
      const cid = await applyClientId(System, req, payload.projectId);
      if (cid.handled) return res.status(cid.status).json(cid.status === 200 ? await systemFor(req.user, cid.body.toObject()) : cid.body);
      if (cid.id) payload._id = cid.id;

      const sys = new System(payload);
      await sys.save();
      await logCreated('systems', sys, req.user);
      return res.status(201).json(sys);
    } catch (err) {
      console.error('[systems] create error', err && (err.stack || err.message || err));
      return res.status(400).json({ error: err && err.message ? String(err.message) : 'Failed to create system' });
    }
  }
);

// Update (PATCH)
router.patch(
  '/:id',
  auth,
  requireObjectIdParam('id'),
  loadSystemProjectId,
  requireFeature('systems'),
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const incoming = pickSystemPayload(req.body);
      delete incoming.projectId; // never allow changing project

      // Permission model (mirrors equipment patch behavior):
      // - Updating system metadata requires `systems.update`
      // - Updating embedded checklists requires `systems.checklists.update`, or being
      //   responsible for one of them, which allows answering it and nothing else
      // - Updating embedded functional tests/signatures requires `systems.functionalTests.update`
      const wantsChecklists = Object.prototype.hasOwnProperty.call(incoming, 'checklists');
      const wantsFunctionalTests = Object.prototype.hasOwnProperty.call(incoming, 'functionalTests');
      const wantsFptSignatures = Object.prototype.hasOwnProperty.call(incoming, 'fptSignatures');
      const wantsFpt = wantsFunctionalTests || wantsFptSignatures;
      const otherKeys = Object.keys(incoming || {}).filter((k) => !['checklists', 'functionalTests', 'fptSignatures'].includes(k));

      if (!wantsChecklists && !wantsFpt && otherKeys.length === 0) {
        return res.status(400).json({ error: 'No fields to update' });
      }

      const existing = wantsChecklists ? await System.findById(id).select('projectId checklists').lean() : null;
      const project = existing && await Project.findById(existing.projectId).select('team').lean();
      const canEditChecklists = wantsChecklists && await hasPermission(req.user, project, 'systems.checklists.update');
      if (wantsChecklists && !canEditChecklists && !hasAssignedChecklist(req.user, project, existing && existing.checklists)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (wantsFpt) {
        await runMiddleware(req, res, requirePermission('systems.functionalTests.update', { projectParam: 'projectId' }));
      }
      if (otherKeys.length) {
        await runMiddleware(req, res, requirePermission('systems.update', { projectParam: 'projectId' }));
      }
      await runMiddleware(req, res, requireActiveProject);

      if (incoming.tag !== undefined) incoming.tag = asStr(incoming.tag, { maxLen: 80 }).trim();
      if (incoming.name !== undefined) incoming.name = asStr(incoming.name, { maxLen: 160 }).trim();
      if (incoming.type !== undefined) incoming.type = asStr(incoming.type, { maxLen: 120 }).trim();
      if (incoming.description !== undefined) incoming.description = sanitizeHtml(asStr(incoming.description), { allowedTags: [], allowedAttributes: {} }).trim();

      if (incoming.tags !== undefined) {
        const normalized = normalizeStringArray(incoming.tags, { maxItemLen: 80, maxItems: 200 });
        if (normalized === null) return res.status(400).json({ error: 'Invalid tags' });
        incoming.tags = normalized;
      }
      if (incoming.attributes !== undefined) {
        const normalized = normalizeAttrPairs(incoming.attributes);
        if (normalized === null) return res.status(400).json({ error: 'Invalid attributes' });
        incoming.attributes = normalized;
      }
      if (incoming.oprItemIds !== undefined) {
        const normalized = normalizeObjectIdArray(incoming.oprItemIds);
        if (normalized === null) return res.status(400).json({ error: 'Invalid oprItemIds' });
        incoming.oprItemIds = normalized;
      }

      if (incoming.equipmentIds !== undefined) {
        const normalized = normalizeObjectIdArray(incoming.equipmentIds);
        if (normalized === null) return res.status(400).json({ error: 'Invalid equipmentIds' });
        incoming.equipmentIds = normalized;
      }
      if (incoming.issueIds !== undefined) {
        const normalized = normalizeObjectIdArray(incoming.issueIds);
        if (normalized === null) return res.status(400).json({ error: 'Invalid issueIds' });
        incoming.issueIds = normalized;
      }

      if (wantsChecklists) {
        const normalized = normalizeMixedJsonArray(incoming.checklists);
        if (normalized === null) return res.status(400).json({ error: 'Invalid checklists' });
        if (canEditChecklists) {
          const problem = checklistWriteProblem(req.user, project, existing && existing.checklists, normalized);
          if (problem) return res.status(403).json({ error: problem });
          incoming.checklists = normalized;
        } else {
          const merged = mergeAssignedAnswers(req.user, project, existing && existing.checklists, normalized);
          if (merged.problem) return res.status(403).json({ error: merged.problem });
          incoming.checklists = merged.checklists;
        }
      }
      if (wantsFunctionalTests) {
        const normalized = normalizeMixedJsonArray(incoming.functionalTests);
        if (normalized === null) return res.status(400).json({ error: 'Invalid functionalTests' });
        incoming.functionalTests = normalized;
      }
      if (wantsFptSignatures) {
        const normalized = normalizeMixedJsonArray(incoming.fptSignatures);
        if (normalized === null) return res.status(400).json({ error: 'Invalid fptSignatures' });
        incoming.fptSignatures = normalized;
      }

      if (incoming.parentSystem !== undefined) {
        if (incoming.parentSystem === null || String(incoming.parentSystem).trim() === '') {
          incoming.parentSystem = null;
        } else {
          const ps = String(incoming.parentSystem).trim();
          if (!isObjectId(ps)) return res.status(400).json({ error: 'Invalid parentSystem' });
          incoming.parentSystem = new mongoose.Types.ObjectId(ps);
        }
      }

      // Prevent self-parenting
      if (incoming.parentSystem && String(incoming.parentSystem) === String(id)) {
        return res.status(400).json({ error: 'parentSystem cannot be self' });
      }

      const before = await System.findById(id).lean();
      const result = await applyOptimisticUpdate(System, id, incoming, readExplicitVersion(req), { new: true, runValidators: true, lean: true });
      if (result.notFound) return res.status(404).json({ error: 'System not found' });
      if (result.conflict) return sendConflict(res, await systemFor(req.user, result.current));
      const updated = result.updated;
      await logUpdated('systems', before, updated, req.user);
      return res.status(200).json(await systemFor(req.user, updated));
    } catch (err) {
      console.error('[systems] update error', err && (err.stack || err.message || err));
      return res.status(400).json({ error: err && err.message ? String(err.message) : 'Failed to update system' });
    }
  }
);

// Delete
router.delete(
  '/:id',
  auth,
  requireObjectIdParam('id'),
  loadSystemProjectId,
  requirePermission('systems.delete', { projectParam: 'projectId' }),
  requireActiveProject,
  requireFeature('systems'),
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const deleted = await System.findByIdAndDelete(id).lean();
      if (!deleted) return res.status(404).json({ error: 'System not found' });
      // Cascade: unset Issue.systemId and pull Activity.systems[] entries.
      try {
        await cascadeSystem(deleted._id);
      } catch (cascadeErr) {
        console.warn('[systems.delete] cascade failed', cascadeErr && cascadeErr.message ? cascadeErr.message : cascadeErr);
      }
      await deleteEntityMedia(deleted.projectId, 'System', deleted._id);
      await logDeleted('systems', deleted, req.user);
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('[systems] delete error', err && (err.stack || err.message || err));
      return res.status(500).json({ error: 'Failed to delete system' });
    }
  }
);

// Bulk upsert Systems by tag (project-scoped)
// Intended for XLSX import from SystemsList export.
router.post(
  '/project/:projectId/bulk-upsert',
  auth,
  requireObjectIdParam('projectId'),
  requireFeature('systems'),
  requirePermission('systems.update', { projectParam: 'projectId' }),
  requirePermission('systems.create', { projectParam: 'projectId' }),
  requireActiveProject,
  async (req, res) => {
    try {
      const projectId = new mongoose.Types.ObjectId(String(req.params.projectId));
      const normalized = normalizeImportSystems(req.body?.systems);
      if (!normalized.ok) {
        return res.status(400).json({ error: normalized.error || 'Invalid import', details: normalized.errors || undefined });
      }

      const systems = normalized.systems || [];
      if (!systems.length) return res.status(200).json({ ok: true, matched: 0, modified: 0, upserted: 0, parentsUpdated: 0 });

      // First pass: upsert base records by tag.
      const ops = systems.map((s) => {
        const set = {
          tag: s.tag,
          name: s.name,
          type: s.type || '',
        };
        if (s.description !== undefined) set.description = s.description;
        if (s.tags !== undefined) set.tags = s.tags;
        if (s.attributes !== undefined) set.attributes = s.attributes;

        return {
          updateOne: {
            filter: { projectId, tag: s.tag },
            update: { $set: set, $setOnInsert: { projectId } },
            upsert: true,
          }
        };
      });

      const result = await System.bulkWrite(ops, { ordered: false });

      // Second pass: resolve parentTag -> parentSystem id and apply.
      const all = await System.find({ projectId }).select('_id tag').lean();
      const byTag = new Map();
      for (const s of all) {
        const t = asStr(s.tag, { maxLen: 80 }).trim();
        if (!t) continue;
        const key = t.toLowerCase();
        if (!byTag.has(key)) byTag.set(key, s._id);
      }

      const parentOps = [];
      for (const row of systems) {
        const selfId = byTag.get(String(row.tag || '').toLowerCase());
        if (!selfId) continue;

        const pt = String(row.parentTag || '').trim();
        if (!pt) {
          parentOps.push({ updateOne: { filter: { _id: selfId }, update: { $set: { parentSystem: null } } } });
          continue;
        }

        const parentId = byTag.get(pt.toLowerCase());
        if (!parentId) continue;
        if (String(parentId) === String(selfId)) continue;
        parentOps.push({ updateOne: { filter: { _id: selfId }, update: { $set: { parentSystem: parentId } } } });
      }
      let parentResult = null;
      if (parentOps.length) {
        parentResult = await System.bulkWrite(parentOps, { ordered: false });
      }
      const ids = [...new Set(systems.map((s) => byTag.get(s.tag.toLowerCase())).filter(Boolean))];
      await logMany('systems', ids, projectId, req.user, {
        action: 'import', message: 'System saved from an imported file', projectMessage: `Systems imported: ${ids.length}`,
      });

      return res.status(200).json({
        ok: true,
        matched: result?.matchedCount || 0,
        modified: result?.modifiedCount || 0,
        upserted: result?.upsertedCount || 0,
        parentsUpdated: parentResult?.modifiedCount || 0,
      });
    } catch (err) {
      console.error('[systems] bulk-upsert error', err && (err.stack || err.message || err));
      return res.status(500).json({ error: 'Failed to import systems' });
    }
  }
);

module.exports = router;
