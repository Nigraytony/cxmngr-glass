// Systems data access: the network, or the local copy while a project is checked
// out and we're offline (see offlineGate.ts).
import http from '../utils/http'
import { db } from './db'
import { viaNetwork } from './offlineGate'
import { clearLinks, localRecords } from './localRecords'
import { staleVersionConflict, type UpdateOptions, type UpdateResult } from './optimistic'

const API_BASE = '/api/systems'
const local = localRecords('system', () => db.systems)

export const systemsRepository = {
  async listByProject(projectId: string): Promise<any[]> {
    return viaNetwork(
      async () => {
        const { data } = await http.get(`${API_BASE}/project/${projectId}`)
        return Array.isArray(data) ? data : []
      },
      async () => local.list(projectId),
      projectId,
    )
  },

  async get(id: string): Promise<any> {
    return viaNetwork(async () => (await http.get(`${API_BASE}/${id}`)).data, async () => local.get(id))
  },

  async create(payload: any): Promise<any> {
    return viaNetwork(async () => (await http.post(API_BASE, payload)).data, async () => local.create(payload), payload.projectId)
  },

  async update(id: string, payload: any, opts: UpdateOptions = {}): Promise<UpdateResult> {
    return viaNetwork<UpdateResult>(
      async () => {
        try {
          const res = await http.patch(`${API_BASE}/${id}`, { ...payload, expectedVersion: opts.expectedVersion ?? undefined })
          return { ok: true, data: res.data }
        } catch (e) {
          const conflict = staleVersionConflict(e)
          if (conflict) return conflict
          throw e
        }
      },
      async () => local.update(id, payload),
    )
  },

  async remove(id: string): Promise<void> {
    return viaNetwork<void>(
      async () => { await http.delete(`${API_BASE}/${id}`) },
      async () => {
        const system = await db.systems.get(id)
        const unsent = await local.remove(id)
        if (!system) return
        await clearLinks('issue', db.issues, system.projectId, (row) => (String(row.systemId?._id || row.systemId || '') === id ? { systemId: null } : null), unsent)
        await clearLinks('activity', db.activities, system.projectId, (row) => (
          Array.isArray(row.systems) && row.systems.some((s: any) => String(s) === id) ? { systems: row.systems.filter((s: any) => String(s) !== id) } : null
        ), unsent)
        // The server leaves these as they are, so only correct what it never knew.
        if (unsent) await clearLinks('system', db.systems, system.projectId, (row) => (String(row.parentSystem || '') === id ? { parentSystem: null } : null), true)
      },
    )
  },
}

export default systemsRepository
