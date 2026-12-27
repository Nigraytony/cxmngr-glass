/** The folder tree from the Documents API as a flat list for a dropdown. */
export function folderChoices(tree: any): Array<{ id: string; path: string }> {
  const out: Array<{ id: string; path: string }> = []
  const walk = (nodes: any) => {
    for (const n of (Array.isArray(nodes) ? nodes : [])) {
      if (n?.id) out.push({ id: String(n.id), path: String(n.labelPath || n.path || n.name || '') })
      walk(n?.children)
    }
  }
  // The root is a nameless folder that holds the top-level ones.
  walk(tree?.root?.children)
  return out.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
}
