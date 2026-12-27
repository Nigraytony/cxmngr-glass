// Reopening the app with no network while a project is checked out.
//
// The sign-in itself can't be renewed offline, so checkout leaves a copy of the
// user and project next to the offline grant. They only open the local copy:
// the server still asks for a valid sign-in when the edits are checked in.
import { db } from './db'
import { isOfflineEnabled } from './offlineFeature'
import { setCheckedOutProject, setOnline } from './offlineGate'
import { toPlain } from './plain'

export async function saveOfflineSession(user: any, project?: any): Promise<void> {
  const meta = await db.meta.get('checkout')
  if (!meta || !user) return
  await db.meta.put({ ...meta, user: toPlain(user) })
  const id = project && String(project._id || project.id || '')
  if (id && id === meta.projectId) {
    const { logs: _l, ...rest } = project
    await db.projects.put({ ...toPlain(rest), _id: id })
  }
}

/** The user to continue as, or null when there is no valid checkout on this device. */
export async function openOfflineSession(): Promise<{ user: any; projectId: string } | null> {
  if (!isOfflineEnabled()) return null
  const meta = await db.meta.get('checkout')
  if (!meta?.user || !(Number(meta.grantExpiresAt) > Date.now())) return null
  setCheckedOutProject(meta.projectId)
  setOnline(false)
  return { user: meta.user, projectId: meta.projectId }
}

/** After signing out, the app must not open again without signing in. */
export async function closeOfflineSession(): Promise<void> {
  const meta = await db.meta.get('checkout')
  if (!meta?.user) return
  const { user: _u, ...rest } = meta
  await db.meta.put(rest)
}
