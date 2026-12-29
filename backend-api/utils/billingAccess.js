const { userMatchesTeamMember } = require('./projectMembership')

/** Who sees and manages a project's subscription. `project` needs `team` and `billingAdminUserId`. */
function canManageBilling(user, project) {
  if (!user || !project) return false;
  const userId = String(user._id || user.id || '');
  const role = user.role || 'user';

  // Global roles can manage billing for all projects.
  if (role === 'globaladmin' || role === 'superadmin') return true;

  // Billing admin is explicitly allowed.
  if (project.billingAdminUserId && String(project.billingAdminUserId) === userId) return true;

  // Project team admins can manage billing.
  const team = Array.isArray(project.team) ? project.team : [];
  const member = team.find((t) => userMatchesTeamMember(t, user));
  return Boolean(member && (member.role === 'admin' || member.role === 'globaladmin'));
}

module.exports = { canManageBilling }
