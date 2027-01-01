// Templates can be read offline, to make equipment from, but only changed online.
import http from '../utils/http'
import { db } from './db'
import { OfflineUnsupportedError, useLocal, viaNetwork } from './offlineGate'
import { countBy, pageOf, type PageParams } from './localRecords'

const API_BASE = '/api/templates'

async function localList(projectId: string): Promise<any[]> {
  const inProject = (t: any) => t.where('projectId').equals(String(projectId)).toArray()
  const [rows, equipment] = await Promise.all([inProject(db.templates), inProject(db.equipment)])
  const instances = countBy(equipment, 'template')
  return rows.map((t: any) => ({ ...t, instancesCount: instances[t._id] || 0 }))
}

const facet = (rows: any[], field: string) => Object.entries(countBy(rows, field)).map(([name, count]) => ({ name, count }))

export const templatesRepository = {
  async listByProject(projectId: string, opts: { details?: boolean } = {}): Promise<any[]> {
    return viaNetwork(
      async () => {
        const { data } = await http.get(`${API_BASE}/project/${projectId}`, { params: opts.details ? { includeDetails: 1 } : {} })
        return Array.isArray(data) ? data : []
      },
      async () => localList(projectId),
      projectId,
    )
  },

  /** One page of the list, with facets; the answer of GET /api/templates. */
  async page(params: PageParams): Promise<any> {
    return viaNetwork(
      async () => (await http.get(API_BASE, { params })).data,
      async () => {
        const rows = await localList(params.projectId)
        const { items, total } = pageOf(rows, params, ['tag', 'title', 'type', 'system'], ['type', 'system', 'status'])
        return { items, total, totalAll: rows.length, types: facet(rows, 'type'), statuses: facet(rows, 'status'), systems: facet(rows, 'system') }
      },
      params.projectId,
    )
  },

  async get(id: string): Promise<any> {
    return viaNetwork(async () => (await http.get(`${API_BASE}/${id}`)).data, async () => (await db.templates.get(id)) || null)
  },

  /** Call before changing a template. */
  assertOnline(): void {
    if (useLocal()) throw new OfflineUnsupportedError('Templates can only be changed online. You can still create equipment from them.')
  },
}

export default templatesRepository
