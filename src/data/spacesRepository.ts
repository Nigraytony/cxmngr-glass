// Spaces data access: the network, or the local copy while a project is checked
// out and we're offline (see offlineGate.ts).
import http from '../utils/http'
import { db } from './db'
import { viaNetwork } from './offlineGate'
import { allPages, clearLinks, countBy, localRecords, pageOf, type PageParams } from './localRecords'
import { staleVersionConflict, type UpdateOptions, type UpdateResult } from './optimistic'

const API_BASE = '/api/spaces'
const PER_PAGE = 200
const local = localRecords('space', () => db.spaces)

/** The model calls it `project`; local tables are indexed by `projectId`. */
export function withProjectId(space: any): any {
  const project = String(space?.project?._id || space?.project || space?.projectId || '')
  return { ...space, project, projectId: project }
}

// Metadata is stored as text, and an empty one is refused.
function toServer(payload: any): any {
  const { metaData, ...rest } = payload
  if (metaData === undefined || metaData === null) return rest
  if (typeof metaData !== 'object') return payload
  return Object.keys(metaData).length ? { ...rest, metaData: JSON.stringify(metaData) } : rest
}

function parentChain(space: any, byId: Map<string, any>): string {
  const parts: string[] = []
  let cur = byId.get(String(space.parentSpace || ''))
  for (let depth = 0; cur && depth < 20; depth++) {
    parts.unshift(String(cur.title || cur.tag || '').trim())
    cur = byId.get(String(cur.parentSpace || ''))
  }
  return parts.filter(Boolean).join(' > ')
}

async function localList(projectId: string): Promise<any[]> {
  const rows = await local.list(projectId)
  const byId = new Map(rows.map((s) => [String(s._id), s]))
  return rows.map((s) => ({ ...s, parentChain: parentChain(s, byId) }))
}

async function localPage(params: PageParams) {
  const rows = await localList(params.projectId)
  const inProject = (t: any) => t.where('projectId').equals(String(params.projectId)).toArray()
  const [equipment, issues] = await Promise.all([inProject(db.equipment), inProject(db.issues)])
  const [equipmentIn, issuesIn, spacesIn] = [countBy(equipment, 'spaceId'), countBy(issues, 'spaceId'), countBy(rows, 'parentSpace')]
  const { items, total } = pageOf(rows, params, ['tag', 'title', 'type'], ['type', 'parentSpace'])
  const typeCounts = countBy(rows, 'type')
  return {
    items: items.map((s) => ({
      ...s, equipmentCount: equipmentIn[s._id] || 0, issuesCount: issuesIn[s._id] || 0, subspacesCount: spacesIn[s._id] || 0,
    })),
    total, types: Object.keys(typeCounts), typeCounts,
  }
}

export const spacesRepository = {
  /** All spaces of a project. `details` adds what only the edit page shows. */
  async listByProject(projectId: string, opts: { details?: boolean } = {}): Promise<any[]> {
    return viaNetwork(
      async () => allPages(async (page) => {
        const params: any = { page, perPage: PER_PAGE }
        if (opts.details) params.includeDetails = 1
        const { data } = await http.get(`${API_BASE}/project/${projectId}`, { params })
        return Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])
      }, PER_PAGE),
      async () => localList(projectId),
      projectId,
    )
  },

  /** One page of the list, with counts; the answer of GET /api/spaces. */
  async page(params: PageParams): Promise<any> {
    return viaNetwork(
      async () => (await http.get(API_BASE, { params })).data,
      async () => localPage(params),
      params.projectId,
    )
  },

  async get(id: string): Promise<any> {
    return viaNetwork(
      // Without this the server leaves out the attributes, and saving would clear them.
      async () => (await http.get(`${API_BASE}/${id}`, { params: { includeAttachments: true } })).data,
      async () => local.get(id),
    )
  },

  async create(payload: any): Promise<any> {
    const body = toServer(withProjectId(payload))
    return viaNetwork(
      async () => (await http.post(API_BASE, body)).data,
      async () => local.create(body),
      body.projectId,
    )
  },

  async update(id: string, payload: any, opts: UpdateOptions = {}): Promise<UpdateResult> {
    const body = toServer(payload)
    return viaNetwork<UpdateResult>(
      async () => {
        try {
          const res = await http.patch(`${API_BASE}/${id}`, { ...body, expectedVersion: opts.expectedVersion ?? undefined })
          return { ok: true, data: res.data }
        } catch (e) {
          const conflict = staleVersionConflict(e)
          if (conflict) return conflict
          throw e
        }
      },
      async () => local.update(id, body),
    )
  },

  async remove(id: string): Promise<void> {
    return viaNetwork<void>(
      async () => { await http.delete(`${API_BASE}/${id}`) },
      async () => {
        const space = await db.spaces.get(id)
        const unsent = await local.remove(id)
        if (!space) return
        const inSpace = (row: any) => (String(row.spaceId?._id || row.spaceId || '') === id ? { spaceId: null } : null)
        await clearLinks('equipment', db.equipment, space.projectId, inSpace, unsent)
        await clearLinks('activity', db.activities, space.projectId, inSpace, unsent)
        await clearLinks('issue', db.issues, space.projectId, inSpace, unsent)
        await clearLinks('space', db.spaces, space.projectId, (row) => (String(row.parentSpace || '') === id ? { parentSpace: '' } : null), unsent)
      },
    )
  },
}

export default spacesRepository
