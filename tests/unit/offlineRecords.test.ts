import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import http from '../../src/utils/http'
import { db } from '../../src/data/db'
import { outbox } from '../../src/data/outbox'
import { checkInProject, checkoutProject, completeCheckout } from '../../src/data/checkout'
import { setCheckedOutProject, setOnline } from '../../src/data/offlineGate'
import { spacesRepository } from '../../src/data/spacesRepository'
import { systemsRepository } from '../../src/data/systemsRepository'
import { tasksRepository } from '../../src/data/tasksRepository'
import { templatesRepository } from '../../src/data/templatesRepository'

beforeEach(async () => {
  if (!db.isOpen()) await db.open()
  await Promise.all(db.tables.map((t) => t.clear()))
  setCheckedOutProject('p1')
  setOnline(false)
})
afterEach(() => {
  setCheckedOutProject(null)
  setOnline(true)
  vi.restoreAllMocks()
})

const ops = async () => (await outbox.all()).map(({ entity, op, entityId, payload }) => ({ entity, op, entityId, payload }))

describe('spaces offline', () => {
  it('creates, edits and lists with the parents and counts the list shows', async () => {
    const level = await spacesRepository.create({ project: 'p1', title: 'Level 1', type: 'Floor', metaData: {} })
    const room = await spacesRepository.create({ project: 'p1', title: 'Room 101', type: 'Room', parentSpace: level._id })
    await spacesRepository.update(room._id, { title: 'Room 102' })
    await db.equipment.put({ _id: 'e1', projectId: 'p1', spaceId: room._id })

    const page = await spacesRepository.page({ projectId: 'p1', page: 1, perPage: 10, sortBy: 'title', sortDir: 'asc' })
    expect(page.items).toMatchObject([
      { title: 'Level 1', subspacesCount: 1, equipmentCount: 0 },
      { title: 'Room 102', parentChain: 'Level 1', equipmentCount: 1 },
    ])
    expect(page).toMatchObject({ total: 2, typeCounts: { Floor: 1, Room: 1 } })
    expect((await spacesRepository.page({ projectId: 'p1', search: '102', type: 'Room' })).total).toBe(1)
    expect((await spacesRepository.page({ projectId: 'p1', search: '102', type: 'Floor' })).total).toBe(0)

    const queued = await ops()
    expect(queued).toMatchObject([{ op: 'create', payload: { project: 'p1', title: 'Level 1' } }, { op: 'create', payload: { title: 'Room 102', _id: room._id } }])
    expect(queued[0].payload).not.toHaveProperty('metaData') // the server refuses an empty one
  })

  it('clears links to a deleted space; the server does that itself unless the space is new', async () => {
    await db.spaces.put({ _id: 's1', projectId: 'p1', title: 'Known', __v: 0 })
    await db.issues.put({ _id: 'i1', projectId: 'p1', spaceId: 's1', __v: 0 })
    await spacesRepository.remove('s1')
    expect((await db.issues.get('i1')).spaceId).toBeNull()
    expect(await ops()).toMatchObject([{ entity: 'space', op: 'delete', entityId: 's1' }])

    await outbox.clear()
    const fresh = await spacesRepository.create({ project: 'p1', title: 'New' })
    await db.issues.put({ _id: 'i2', projectId: 'p1', spaceId: fresh._id, __v: 0 })
    await spacesRepository.remove(fresh._id)
    expect(await ops()).toMatchObject([{ entity: 'issue', op: 'update', entityId: 'i2', payload: { spaceId: null } }])
  })
})

describe('systems offline', () => {
  it('takes a deleted system off issues and activities', async () => {
    await db.systems.put({ _id: 'y1', projectId: 'p1', name: 'CHW', __v: 0 })
    await db.activities.put({ _id: 'a1', projectId: 'p1', systems: ['y1', 'y2'] })
    await systemsRepository.remove('y1')
    expect((await db.activities.get('a1')).systems).toEqual(['y2'])
    expect(await ops()).toMatchObject([{ entity: 'system', op: 'delete' }])
  })
})

describe('tasks offline', () => {
  beforeEach(() => db.tasks.bulkPut([
    { _id: 't0', projectId: 'p1', wbs: '2.0', start: '2027-01-01' },
    { _id: 't1', projectId: 'p1', wbs: '2.1', start: '2027-01-03', activityId: 'a1' },
    { _id: 't2', projectId: 'p1', wbs: '2.1.1', start: '2027-01-02' },
    { _id: 't3', projectId: 'p1', wbs: '20.1' },
  ]))

  it('lists newest first and filters by activity', async () => {
    expect((await tasksRepository.list({ projectId: 'p1' })).map((t) => t._id)).toEqual(['t1', 't2', 't0', 't3'])
    expect((await tasksRepository.list({ projectId: 'p1', activityId: 'a1', deleted: false })).map((t) => t._id)).toEqual(['t1'])
  })

  it('completes a group and deletes one the way the server picks them', async () => {
    await tasksRepository.updateGroup('t0', { projectId: 'p1', status: 'Completed', percentComplete: 100 })
    expect((await db.tasks.toArray()).filter((t) => t.status === 'Completed').map((t) => t._id)).toEqual(['t0', 't1', 't2'])
    expect(await tasksRepository.removeGroup('t1')).toEqual(['t1', 't2'])
    expect((await ops()).map((o) => `${o.op} ${o.entityId}`).sort()).toEqual(['delete t1', 'delete t2', 'update t0'])
  })
})

describe('templates offline', () => {
  it('can be read and counted, not changed', async () => {
    await db.templates.bulkPut([{ _id: 'm1', projectId: 'p1', title: 'AHU', type: 'Air', checklists: [{}] }, { _id: 'm2', projectId: 'p1', title: 'Pump', type: 'Water' }])
    await db.equipment.put({ _id: 'e1', projectId: 'p1', template: 'm1' })
    const page = await templatesRepository.page({ projectId: 'p1', type: 'Air' })
    expect(page).toMatchObject({ total: 1, totalAll: 2, items: [{ _id: 'm1', instancesCount: 1 }] })
    expect(page.types).toEqual([{ name: 'Air', count: 1 }, { name: 'Water', count: 1 }])
    expect((await templatesRepository.get('m1')).checklists).toHaveLength(1)
    expect(() => templatesRepository.assertOnline()).toThrow(/only be changed online/)
    setOnline(true)
    expect(() => templatesRepository.assertOnline()).not.toThrow()
  })
})

// ---- checkout and check-in ------------------------------------------------

// A small stand-in for the server: one list of records per kind.
function server(kind: string, records: any[]) {
  const sent: any[] = []
  const byId = new Map(records.map((r) => [r._id, r]))
  const repo = {
    listByProject: async () => [...byId.values()],
    listAll: async () => [...byId.values()],
    list: async () => [...byId.values()],
    get: async (id: string) => byId.get(id) || null,
    create: async (r: any) => { sent.push(['create', kind, r._id]); byId.set(r._id, r); return r },
    update: async (id: string, p: any) => { sent.push(['update', kind, id, p]); byId.set(id, { ...byId.get(id), ...p }); return { ok: true } },
    remove: async (id: string) => { sent.push(['delete', kind, id]); byId.delete(id) },
  }
  return { repo, sent, byId }
}
const empty = () => server('', []).repo
const reposWith = (repos: any) => ({ activities: empty(), issues: empty(), equipment: empty(), actions: empty(), ...repos }) as any
const forbidden = async () => { throw { response: { status: 403, data: {} } } }

describe('checkout', () => {
  it('saves spaces, systems, tasks and templates, and skips what the person may not read', async () => {
    const summary = await checkoutProject('p1', { repos: reposWith({
      spaces: server('space', [{ _id: 's1', project: 'p1' }]).repo,
      systems: server('system', [{ _id: 'y1', projectId: 'p1' }]).repo,
      tasks: { listAll: forbidden },
      templates: server('template', [{ _id: 'm1', projectId: 'p1' }]).repo,
    }) })
    expect(summary).toMatchObject({ spaces: 1, systems: 1, tasks: 0, templates: 1 })
    expect((await db.meta.get('checkout'))?.saved).toMatchObject({ spaces: 1, tasks: 0 })
    expect(await spacesRepository.listByProject('p1')).toMatchObject([{ _id: 's1' }]) // indexed by projectId
  })

  it('completes a checkout of an older app version once, keeping its edits', async () => {
    await db.meta.put({ key: 'checkout', projectId: 'p1', checkedOutAt: 1 })
    await db.equipment.put({ _id: 'e1', projectId: 'p1', tag: 'edited here' })
    const repos = reposWith({ spaces: server('space', [{ _id: 's1', project: 'p1' }]).repo })
    expect(await completeCheckout({ repos })).toBe(true)
    expect((await db.meta.get('checkout'))?.saved).toMatchObject({ equipment: 1, spaces: 1 })
    expect((await db.equipment.get('e1')).tag).toBe('edited here')
    expect(await completeCheckout({ repos })).toBe(false)
  })

  it('reads every space, however many pages there are', async () => {
    setOnline(true)
    const all = Array.from({ length: 450 }, (_, i) => ({ _id: `s${i}` }))
    vi.spyOn(http, 'get').mockImplementation((async (_url: string, { params }: any) => ({
      data: { items: all.slice((params.page - 1) * params.perPage, params.page * params.perPage), total: all.length },
    })) as any)
    expect(await spacesRepository.listByProject('p1')).toHaveLength(450)
  })
})

describe('check-in', () => {
  it('sends new records in the order they refer to each other', async () => {
    const [space, system, equipment, task] = [server('space', []), server('system', []), server('equipment', []), server('task', [])]
    await tasksRepository.create({ projectId: 'p1', name: 'T' })
    await outbox.recordWrite({ entity: 'equipment', op: 'create', entityId: 'e1', projectId: 'p1', payload: { _id: 'e1' } })
    await systemsRepository.create({ projectId: 'p1', name: 'Y' })
    await spacesRepository.create({ project: 'p1', title: 'S' })
    const sent: string[] = []
    for (const s of [space, system, equipment, task]) s.sent.push = ((x: any) => sent.push(x[1])) as any
    const report = await checkInProject({ repos: reposWith({ spaces: space.repo, systems: system.repo, equipment: equipment.repo, tasks: task.repo }) })
    expect(report).toMatchObject({ applied: 4, remaining: 0 })
    expect(sent).toEqual(['space', 'system', 'equipment', 'task'])
  })

  it.each([
    ['space', () => db.spaces, () => spacesRepository, 'spaces', 'title'],
    ['system', () => db.systems, () => systemsRepository, 'systems', 'name'],
    ['task', () => db.tasks, () => tasksRepository, 'tasks', 'name'],
  ] as any[])('combines a %s edit with a change the server did not count as a version', async (kind, table, repo, key, field) => {
    const before = { _id: 'r1', projectId: 'p1', [field]: 'Old', tags: ['a'], description: 'x', __v: 0 }
    await table().put(before)
    await repo().update('r1', { ...before, [field]: 'Mine' })
    const live = server(kind, [{ ...before, tags: ['a', 'b'] }])
    expect(await checkInProject({ repos: reposWith({ [key]: live.repo }) })).toMatchObject({ applied: 1, review: 0 })
    expect(live.sent).toEqual([['update', kind, 'r1', { [field]: 'Mine' }]])

    // The same field on both sides is the user's call.
    await table().put(before)
    await repo().update('r1', { [field]: 'Mine again' })
    expect(await checkInProject({ repos: reposWith({ [key]: server(kind, [{ ...before, [field]: 'Theirs' }]).repo }) })).toMatchObject({ applied: 0, review: 1 })
  })

  it('asks before deleting something a teammate changed, also after an edit here', async () => {
    const before = { _id: 's1', projectId: 'p1', title: 'Old', __v: 0 }
    await db.spaces.put(before)
    await spacesRepository.update('s1', { title: 'Mine' })
    await spacesRepository.remove('s1')
    const changed = server('space', [{ ...before, notes: 'new' , title: 'Theirs' }])
    expect(await checkInProject({ repos: reposWith({ spaces: changed.repo }) })).toMatchObject({ review: 1 })
    expect(changed.sent).toEqual([])
    const unchanged = server('space', [{ ...before, updatedAt: 'later', equipmentCount: 3 }])
    expect(await checkInProject({ repos: reposWith({ spaces: unchanged.repo }) })).toMatchObject({ applied: 1, remaining: 0 })
    expect(unchanged.sent).toEqual([['delete', 'space', 's1']])
  })

  it('tries a refused space move again after the others, once', async () => {
    await db.spaces.bulkPut([{ _id: 'a', projectId: 'p1', parentSpace: '' }, { _id: 'b', projectId: 'p1', parentSpace: 'a' }])
    await spacesRepository.update('a', { parentSpace: 'b' })
    await spacesRepository.update('b', { parentSpace: '' })
    const live = server('space', [{ _id: 'a', parentSpace: '' }, { _id: 'b', parentSpace: 'a' }])
    const update = live.repo.update
    live.repo.update = async (id, p) => {
      if (p.parentSpace && live.byId.get(p.parentSpace)?.parentSpace === id) throw { response: { status: 400, data: { error: 'cycle' } } }
      return update(id, p)
    }
    expect(await checkInProject({ repos: reposWith({ spaces: live.repo }) })).toMatchObject({ applied: 2, failed: [], remaining: 0 })
    expect(live.byId.get('a').parentSpace).toBe('b')
  })
})
