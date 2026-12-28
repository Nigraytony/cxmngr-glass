// The token from an invitation email's link. It is kept while the person signs
// up or signs in, then sent when they accept, to show the address is theirs.
const KEY = 'invite.token'

export function rememberInviteToken(token: unknown) {
  const value = String(token || '').trim()
  if (!/^[a-f0-9]{40}$/i.test(value)) return
  try { sessionStorage.setItem(KEY, value) } catch (e) { /* no storage */ }
}

export function inviteToken(): string {
  try { return sessionStorage.getItem(KEY) || '' } catch (e) { return '' }
}

export function forgetInviteToken() {
  try { sessionStorage.removeItem(KEY) } catch (e) { /* no storage */ }
}

/** Where someone who followed an invitation link goes once signed in. */
export const INVITATIONS_ROUTE = { name: 'profile', query: { tab: 'projects' } }
