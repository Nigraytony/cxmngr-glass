// Pages that need the server. Every other page works from the local copy while
// a project is checked out (see src/data/README.md).
const ONLINE_ONLY = new Set(['agent', 'opr', 'opr-items', 'documents', 'projects', 'project-settings', 'final-report', 'custom-reports'])

export function isOnlineOnlyPage(name: unknown): boolean {
  const page = String(name || '')
  return ONLINE_ONLY.has(page) || page === 'admin' || page.startsWith('admin-')
}

/** Pages that can be read offline but not changed. */
export function isReadOnlyOffline(name: unknown): boolean {
  return name === 'templates' || name === 'template-edit'
}
