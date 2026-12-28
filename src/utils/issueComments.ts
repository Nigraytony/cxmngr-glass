/**
 * The comments to send when saving an issue. Leaving one out doesn't delete it
 * (this copy may be old), so a removed one is named; see backend-api/utils/comments.js.
 */
export function commentsForSave(list: any[], removed?: any): any[] {
  const out: any[] = (list || []).map((c: any) => ({
    ...(c?._id ? { _id: c._id } : {}),
    userId: c?.userId || c?.user?.id || c?.user?._id || undefined,
    name: c?.name || '',
    text: c?.text || c?.comment || c?.content || '',
    createdAt: c?.createdAt || new Date().toISOString(),
    avatar: safeAvatar(c?.avatar),
  }))
  if (removed?._id) out.push({ _id: removed._id, removed: true })
  return out
}

/** The list to show after a save: what the server stored, or `sent` if it didn't say. */
export function commentsAfterSave(saved: any, sent: any[]): any[] {
  return (Array.isArray(saved?.comments) ? saved.comments : sent).filter((c: any) => !c?.removed)
}

// Leave out embedded pictures and very long links to keep the request small.
function safeAvatar(a?: string): string {
  const s = String(a || '')
  return s.length <= 1024 && /^https?:\/\//i.test(s) ? s : ''
}
