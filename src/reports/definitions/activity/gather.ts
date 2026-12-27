// What belongs in an activity's report: its issues and photos. Shared by the
// activity page and the custom report, so both print the same thing.

export type ReportPhoto = { dataUrl: string; caption?: string; tags?: string[]; issueRefs?: string[]; isCover?: boolean }

const idOf = (v: any) => String(v?.id || v?._id || v || '')
const list = (v: any): any[] => (Array.isArray(v) ? v : [])

/** `equipment` are full records; `azurePhotos` keep the activity's own order. */
export function activityReportScope(input: {
  activity: any
  equipment: any[]
  allIssues: any[]
  azurePhotos: Array<{ dataUrl: string; fileId: string }>
  photoCap?: number
}): { scopedIssues: any[]; directIds: Set<string>; reportPhotos: ReportPhoto[] } {
  const { activity, equipment, allIssues, azurePhotos, photoCap = 60 } = input
  const activityId = idOf(activity)

  // Issues: linked to the activity, plus the open ones on its equipment.
  const directIds = new Set<string>(list(activity?.issues).map(idOf))
  const tagById = new Map(equipment.map((e) => [idOf(e), String(e?.tag || '')]))
  const scopeTags = new Set(equipment.map((e) => String(e?.tag || '').toLowerCase()).filter(Boolean))
  const eqIssueIds = new Set<string>()
  for (const eq of equipment) {
    for (const owner of [eq, ...list(eq?.functionalTests), ...list(eq?.checklists), ...list(eq?.components)]) {
      for (const ref of list(owner?.issues)) if (idOf(ref)) eqIssueIds.add(idOf(ref))
    }
  }
  // Issues name their equipment by id; the report groups them by tag.
  const linkedEquipment = (it: any) => [it?.assetId, ...list(it?.equipmentIds)].map(idOf).find((id) => id && tagById.has(id))
  const scopedIssues = allIssues.filter((it) => {
    const id = idOf(it)
    if (directIds.has(id)) return true
    if (activityId && String(it?.activityId || '') === activityId) { directIds.add(id); return true }
    if (['closed', 'cancelled'].includes(String(it?.status || '').toLowerCase())) return false
    return eqIssueIds.has(id) || !!linkedEquipment(it) || scopeTags.has(String(it?.tag || '').toLowerCase())
  }).map((it) => {
    const eqId = linkedEquipment(it)
    if (!eqId) return it
    const known = it?.origin || directIds.has(idOf(it)) || eqIssueIds.has(idOf(it))
    return { ...it, tag: it?.tag || tagById.get(eqId), origin: known ? it?.origin : 'equipment' }
  })

  // Photos: the documents folder, then older ones kept on the record.
  const issueNoById = new Map(allIssues.map((it) => [idOf(it), String(it?.number ?? '')]))
  const metaBag: any = activity?.photoMeta && typeof activity.photoMeta === 'object' ? activity.photoMeta : {}
  const reportPhotos: ReportPhoto[] = []
  const pushPhoto = (dataUrl: string, meta: any) => {
    if (!dataUrl || meta?.includeInReport === false) return
    reportPhotos.push({
      dataUrl,
      caption: String(meta?.caption || ''),
      tags: list(meta?.equipmentTags).map((t) => String(t)).filter(Boolean),
      issueRefs: list(meta?.issueIds).map((v) => issueNoById.get(idOf(v)) || '').filter(Boolean).map((n) => `#${n}`),
      isCover: meta?.isCover === true,
    })
  }
  for (const p of azurePhotos) pushPhoto(p.dataUrl, metaBag[p.fileId] || {})
  for (const p of list(activity?.photos)) {
    if (reportPhotos.length >= photoCap) break
    pushPhoto(String(p?.data || p?.url || ''), p)
  }
  // Cover photo first (it becomes the hero), then issue-linked, then the rest.
  reportPhotos.sort((a, b) => Number(!!b.isCover) - Number(!!a.isCover) || Number(!!b.issueRefs?.length) - Number(!!a.issueRefs?.length))
  return { scopedIssues, directIds, reportPhotos }
}
