// Tasks data access: the network, or the local copy while a project is checked
// out and we're offline (see offlineGate.ts).
import http from '../utils/http'
import { db } from './db'
import { viaNetwork } from './offlineGate'
import { allPages, localRecords } from './localRecords'
import { withVersion, staleVersionConflict, type UpdateOptions, type UpdateResult } from './optimistic'

const API_BASE = '/api/tasks'
const PER_PAGE = 1000
const local = localRecords('task', () => db.tasks)

export interface ListTasksParams {
  projectId: string
  activityId?: string
  deleted?: boolean
  limit?: number // online only
}

async function localList(p: ListTasksParams): Promise<any[]> {
  return (await local.list(p.projectId))
    .filter((t) => p.activityId === undefined || String(t.activityId || '') === String(p.activityId))
    .filter((t) => p.deleted === undefined || Boolean(t.deleted) === p.deleted)
    .sort((a, b) => String(b.start || '').localeCompare(String(a.start || '')))
}

/** A task and the ones under it, found by their WBS numbers as the server does. */
async function localGroup(id: string, prefixOf: (wbs: string) => string): Promise<any[]> {
  const task = await local.get(id)
  if (!task) return []
  const prefix = task.wbs ? prefixOf(String(task.wbs)) : ''
  if (!prefix) return [task]
  return (await local.list(task.projectId)).filter((t) => String(t.wbs || '') === prefix || String(t.wbs || '').startsWith(`${prefix}.`))
}

/** "2.0" heads the group "2.x", so its group is everything under "2". */
function groupPrefix(wbs: string): string {
  const parts = wbs.split('.')
  return parts.length > 1 && Number(parts[parts.length - 1]) === 0 ? parts.slice(0, -1).join('.') : wbs
}

export const tasksRepository = {
  async list(params: ListTasksParams): Promise<any[]> {
    return viaNetwork(
      async () => {
        const { data } = await http.get(API_BASE, { params })
        return Array.isArray(data?.tasks) ? data.tasks : []
      },
      async () => localList(params),
      params.projectId,
    )
  },

  /** Every task of a project, however many there are. */
  async listAll(projectId: string): Promise<any[]> {
    return viaNetwork(
      async () => allPages(async (page) => {
        const { data } = await http.get(API_BASE, { params: { projectId, limit: PER_PAGE, skip: (page - 1) * PER_PAGE } })
        return Array.isArray(data?.tasks) ? data.tasks : []
      }, PER_PAGE),
      async () => localList({ projectId }),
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
          return { ok: true, data: (await http.patch(`${API_BASE}/${id}`, withVersion(payload, opts.expectedVersion))).data }
        } catch (e) {
          const conflict = opts.expectedVersion == null ? null : staleVersionConflict(e)
          if (conflict) return conflict
          throw e
        }
      },
      async () => local.update(id, payload),
    )
  },

  /** Set status and progress on a task and every task under it. */
  async updateGroup(id: string, fields: { projectId?: string; status?: string; percentComplete?: number }): Promise<void> {
    return viaNetwork<void>(
      async () => { await http.patch(`${API_BASE}/subtree/${id}`, fields) },
      async () => {
        const { projectId: _p, ...patch } = fields
        for (const t of await localGroup(id, groupPrefix)) await local.update(t._id, patch)
      },
    )
  },

  /** Delete a task and every task under it; resolves to the ids that are gone. */
  async removeGroup(id: string): Promise<string[]> {
    return viaNetwork(
      async () => {
        const { data } = await http.delete(`${API_BASE}/subtree/${id}`, { params: { hard: true } })
        return Array.isArray(data?.ids) ? data.ids.map(String) : []
      },
      async () => {
        const ids = (await localGroup(id, (wbs) => wbs)).map((t) => String(t._id))
        for (const t of ids) await local.remove(t)
        return ids
      },
    )
  },

  // Check-in sends the deletes one by one.
  async remove(id: string): Promise<void> {
    return viaNetwork<void>(
      async () => { await http.delete(`${API_BASE}/${id}`, { params: { hard: true } }) },
      async () => { await local.remove(id) },
    )
  },
}

export default tasksRepository
