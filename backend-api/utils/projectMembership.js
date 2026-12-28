// Who belongs to a project. Every route uses these; don't compare team entries by hand.

function asString(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function isGlobalAdmin(user) {
  const role = asString(user && user.role).trim().toLowerCase();
  return role === 'globaladmin' || role === 'superadmin';
}

// Set on a team entry by an invitation, until the person accepts it.
const INVITED = 'invited';

/**
 * Is this team entry the given person, with access? An invitation that hasn't
 * been accepted gives none. An entry that names an account belongs to that
 * account; one with only an email goes to whoever owns the address.
 */
function userMatchesTeamMember(member, user) {
  if (!member || !user || member.status === INVITED) return false;
  const userId = asString(user._id || user.id).trim();
  const memberId = asString(member._id || member.id).trim();
  if (memberId) return memberId === userId;
  const userEmail = asString(user.email).trim().toLowerCase();
  const memberEmail = asString(member.email).trim().toLowerCase();
  return Boolean(userEmail && userEmail === memberEmail && !emailUnproven(user));
}

// `verifiedEmail` is the address the person has shown they receive mail at. It
// is missing on accounts from before it was recorded; those keep the access
// they had.
function emailUnproven(user) {
  return user.verifiedEmail != null && !hasProvenEmail(user);
}

function hasProvenEmail(user) {
  const email = asString(user && user.email).trim().toLowerCase();
  return Boolean(email && asString(user.verifiedEmail) === email);
}

function isProjectMember(project, user) {
  if (!project || !user) return false;
  if (isGlobalAdmin(user)) return true;
  const userId = asString(user._id || user.id).trim();
  const users = Array.isArray(project.users) ? project.users : [];
  if (userId && users.some((u) => asString(u) === userId)) return true;
  const team = Array.isArray(project.team) ? project.team : [];
  return team.some((m) => userMatchesTeamMember(m, user));
}

function isProjectAdmin(project, user) {
  if (!project || !user) return false;
  if (isGlobalAdmin(user)) return true;
  const team = Array.isArray(project.team) ? project.team : [];
  return team.some((m) => {
    if (!userMatchesTeamMember(m, user)) return false;
    const role = asString(m && m.role).trim().toLowerCase();
    return role === 'admin' || role === 'globaladmin';
  });
}

module.exports = { INVITED, hasProvenEmail, isGlobalAdmin, userMatchesTeamMember, isProjectMember, isProjectAdmin };
