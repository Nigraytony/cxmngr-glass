// The offline side shared by spaces, systems and tasks: reads and writes go to
// IndexedDB, and every write is queued for check-in.
import type { Table } from 'dexie'
import type { EntityType } from './db'
import { outbox, baseOf } from './outbox'
import { newObjectId } from './clientId'
import { getCheckedOutProjectId } from './offlineGate'
import { toPlain } from './plain'
import type { UpdateResult } from './optimistic'

const nowIso = () => new Date().toISOString()

export function localRecords(entity: EntityType, table: () => Table<any, string>) {
  return {
    async list(projectId: string): Promise<any[]> {
      return table().where('projectId').equals(String(projectId)).toArray()
    },

    async get(id: string): Promise<any> {
      return (await table().get(String(id))) || null
    },

    async create(payload: any): Promise<any> {
      const _id = newObjectId()
      const record = toPlain({ ...payload, _id, createdAt: nowIso(), updatedAt: nowIso() })
      await table().put(record)
      await outbox.recordWrite({ entity, op: 'create', entityId: _id, projectId: String(payload.projectId), payload: { ...payload, _id } })
      return record
    },

    async update(id: string, payload: any): Promise<UpdateResult> {
      const current = await table().get(String(id))
      const record = toPlain({ ...(current || {}), ...payload, _id: String(id), updatedAt: nowIso() })
      await table().put(record)
      await outbox.recordWrite({
        entity, op: 'update', entityId: String(id),
        projectId: String(current?.projectId || payload.projectId || getCheckedOutProjectId() || ''),
        payload, expectedVersion: current?.__v, base: baseOf(current),
      })
      return { ok: true, data: record }
    },

    /** Resolves to true when the server never knew the record, so nothing is sent. */
    async remove(id: string): Promise<boolean> {
      const current = await table().get(String(id))
      await table().delete(String(id))
      const queued = await outbox.recordWrite({
        entity, op: 'delete', entityId: String(id), projectId: String(current?.projectId || getCheckedOutProjectId() || ''),
        expectedVersion: current?.__v, base: baseOf(current),
      })
      return queued === null
    },
  }
}

/**
 * Clear links to a record that was deleted offline. The server does the same
 * when the delete arrives, unless it never knew the record: then the cleared
 * links have to be sent too.
 */
export async function clearLinks(entity: EntityType, table: Table<any, string>, projectId: string, patchFor: (row: any) => any | null, send: boolean): Promise<void> {
  const rows = await table.where('projectId').equals(String(projectId)).toArray()
  for (const row of rows) {
    const patch = patchFor(row)
    if (!patch) continue
    if (send) await localRecords(entity, () => table).update(row._id, patch)
    else await table.put({ ...row, ...patch })
  }
}

// ---- lists ---------------------------------------------------------------

export interface PageParams {
  projectId: string
  page?: number
  perPage?: number
  search?: string
  sortBy?: string
  sortDir?: 'asc' | 'desc'
  [filter: string]: any
}

/** Search, filter, sort and page local rows the way the list endpoints do. */
export function pageOf(rows: any[], params: PageParams, searchFields: string[], filterFields: string[]): { items: any[]; total: number } {
  const text = (v: any) => String(v ?? '').toLowerCase()
  const q = text(params.search).trim()
  const wanted = filterFields.filter((f) => params[f] && text(params[f]) !== 'all')
  const found = rows
    .filter((r) => wanted.every((f) => String(r[f] ?? '') === String(params[f])))
    .filter((r) => !q || searchFields.some((f) => text(r[f]).includes(q)))
  const key = params.sortBy || 'updatedAt'
  const dir = params.sortDir === 'asc' ? 1 : -1
  found.sort((a, b) => dir * String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }))
  const perPage = Number(params.perPage) || found.length || 1
  const start = (Math.max(1, Number(params.page) || 1) - 1) * perPage
  return { items: found.slice(start, start + perPage), total: found.length }
}

export function countBy(rows: any[], field: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rows) {
    const value = String(r[field] ?? '')
    if (value) out[value] = (out[value] || 0) + 1
  }
  return out
}

/** Read every page of a list; `fetchPage` resolves to one page of rows. */
export async function allPages(fetchPage: (page: number) => Promise<any[]>, perPage: number): Promise<any[]> {
  const byId = new Map<string, any>()
  for (let page = 1; ; page++) {
    const items = await fetchPage(page)
    for (const it of items) byId.set(String(it._id || it.id), it)
    if (items.length < perPage) return [...byId.values()]
  }
}

