// A project as this person may see it. Every route that sends one uses this.
const { hasPermission } = require('../middleware/rbac')
const { canManageBilling } = require('./billingAccess')
const { INVITED, userMatchesTeamMember } = require('./projectMembership')

const BILLING = /^(stripe|billingAdmin)/

const without = (object, test) => Object.fromEntries(Object.entries(object).filter(([key]) => !test(key)))

/**
 * The team sees each other's names and email addresses. Billing is for those who
 * manage it; what others may do, and addresses of people who were invited but
 * haven't joined, are for those who manage the team.
 */
async function projectFor(user, project) {
  if (!project) return project
  let out = typeof project.toJSON === 'function' ? project.toJSON() : project
  if (!canManageBilling(user, out)) {
    out = without(out, (key) => BILLING.test(key))
    const workshop = out.addons && out.addons.oprWorkshop
    if (workshop) out.addons = { ...out.addons, oprWorkshop: without(workshop, (key) => BILLING.test(key)) }
  }
  const managesTeam = await hasPermission(user, out, 'projects.users.manage') || await hasPermission(user, out, 'projects.roles.manage')
  if (!managesTeam && Array.isArray(out.team)) {
    const team = out.team.map((m) => (
      !m || userMatchesTeamMember(m, user) ? m : without(m, (key) => key === 'permissions' || (key === 'email' && m.status === INVITED))
    ))
    out = { ...out, team }
  }
  return out
}

module.exports = { projectFor }
