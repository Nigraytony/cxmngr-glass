const Role = require('../models/role');
const mongoose = require('mongoose');
const { ProjectIdError, requestProjectId } = require('./projectId');
const { isGlobalAdmin, userMatchesTeamMember } = require('../utils/projectMembership');

const FULL_ACCESS_ROLES = new Set(['admin', 'cxa']);

const isFullAccessRole = (role) => FULL_ACCESS_ROLES.has(String(role || '').trim().toLowerCase());

const roleDocHas = (roleDoc, permission) => Boolean(roleDoc && Array.isArray(roleDoc.permissions) && roleDoc.permissions.includes(permission));

/**
 * The one rule for what a person may do in a project. The website's routes and
 * the Agent both use it. `project` needs `_id` and `team`; it may be null for
 * permissions that aren't tied to a project.
 */
async function hasPermission(user, project, permission) {
  if (!user) return false;
  if (isGlobalAdmin(user)) return true;

  const team = project && Array.isArray(project.team) ? project.team : [];
  const member = team.find((t) => userMatchesTeamMember(t, user));
  if (member) {
    if (Array.isArray(member.permissions) && member.permissions.includes(permission)) return true;
    // 'admin' and 'CxA' (commissioning agent) run the project.
    if (isFullAccessRole(member.role)) return true;
    if (member.role) {
      const roleDoc = await Role.findOne({ name: member.role, scope: 'project', projectId: project._id }).lean();
      if (roleDocHas(roleDoc, permission)) return true;
    }
  }

  // A global role document matching the user's global role
  const roleName = String(user.role || '').trim();
  if (!roleName) return false;
  return roleDocHas(await Role.findOne({ name: roleName, scope: 'global' }).lean(), permission);
}

/**
 * Why `user` may not give a team member this role and these permissions, or ''.
 * Someone who manages the team can't hand out more than they have themselves.
 */
async function grantProblem(user, project, { role, permissions = [] }) {
  const team = project && Array.isArray(project.team) ? project.team : [];
  const self = team.find((t) => userMatchesTeamMember(t, user));
  if (isGlobalAdmin(user) || (self && isFullAccessRole(self.role))) return '';
  if (isFullAccessRole(role)) return 'Only a project admin or CxA can give someone the admin or CxA role';
  for (const p of permissions) {
    // eslint-disable-next-line no-await-in-loop
    if (!await hasPermission(user, project, String(p))) return `You can't give a permission you don't have yourself (${p})`;
  }
  return '';
}

// requirePermission(permission, opts)
// opts: { projectParam: 'projectId' } - where the project id is in the route params.
// Otherwise it comes from the body or query, which must agree (see projectId.js).
const requirePermission = (permission, opts = {}) => {
  return async (req, res, next) => {
    try {
      if (!req.user) return res.status(401).send({ error: 'Please authenticate.' });
      const param = opts && opts.projectParam;
      let projectId = '';
      if (param) {
        projectId = String(req.params[param] || requestProjectId(req) || '');
        if (projectId && !mongoose.Types.ObjectId.isValid(projectId)) return res.status(400).send({ error: `Invalid ${param}` });
      }
      if (isGlobalAdmin(req.user)) return next();

      let project = null;
      if (projectId) {
        // lazy-load Project model to avoid circular deps
        const Project = require('../models/project');
        project = await Project.findById(projectId).select('team').lean();
      }
      if (await hasPermission(req.user, project, permission)) return next();
      return res.status(403).send({ error: 'Forbidden' });
    } catch (err) {
      if (err instanceof ProjectIdError) return res.status(400).send({ error: err.message });
      console.error('[rbac] permission check error', err && err.message ? err.message : err);
      return res.status(500).send({ error: 'RBAC error' });
    }
  };
};

module.exports = { requirePermission, hasPermission, grantProblem, isFullAccessRole };
