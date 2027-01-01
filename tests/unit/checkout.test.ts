import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '../../src/data/db'
import { outbox } from '../../src/data/outbox'
import { checkoutProject, checkInProject, dropOp, restoreDeleted, confirmDelete } from '../../src/data/checkout'

async function resetDb() {
  if (!db.isOpen()) await db.open()
  await Promise.all(db.tables.map((t) => t.clear()))
}

// Records every repo call so tests can assert dispatch + args.
function makeRepos(overrides: any = {}) {
  const calls: any[] = []
  const spy = (name: string, ret: any = {}) => (...args: any[]) => { calls.push([name, ...args]); return Promise.resolve(ret) }
  const repos: any = {
    activities: { list: async () => [], get: async () => ({ __v: 0 }), create: spy('activities.create'), update: spy('activities.update', { ok: true }), remove: spy('activities.remove'), listByProject: undefined },
    issues: { list: async () => [], get: async () => ({ __v: 0 }), create: spy('issues.create'), update: spy('issues.update', { ok: true }), remove: spy('issues.remove') },
    equipment: { listByProject: async () => [], get: async () => ({ __v: 0 }), create: spy('equipment.create'), update: spy('equipment.update', { ok: true }), remove: spy('equipment.remove') },
    actions: { list: async () => [], get: async () => ({ __v: 0 }), create: spy('actions.create'), update: spy('actions.update', {}), remove: spy('actions.remove') },
    calls,
  }
  // Shallow-merge per-entity overrides.
  for (const k of Object.keys(overrides)) repos[k] = { ...repos[k], ...overrides[k] }
  return repos
}

describe('checkInProject', () => {
  beforeEach(resetDb)

  it('drains the outbox through the repositories in order and clears applied ops', async () => {
    await outbox.enqueue({ entity: 'issue', op: 'create', entityId: 'i1', projectId: 'p1', payload: { title: 'x' } })
    await outbox.enqueue({ entity: 'equipment', op: 'update', entityId: 'e1', projectId: 'p1', payload: { tag: 'T' }, expectedVersion: 2 })
    await outbox.enqueue({ entity: 'activity', op: 'delete', entityId: 'a1', projectId: 'p1' })

    const repos = makeRepos()
    const report = await checkInProject({ repos })

    expect(report.applied).toBe(3)
    expect(report.remaining).toBe(0)
    expect(report.review).toBe(0)
    expect(await outbox.count()).toBe(0)

    expect(repos.calls).toEqual([
      ['issues.create', { title: 'x' }],
      ['equipment.update', 'e1', { tag: 'T' }, { expectedVersion: 2 }],
      ['activities.remove', 'a1', 'p1'],
    ])
  })

  it.each(['activity', 'equipment'])('sends comments and issue links of a new %s once the issues exist', async (entity) => {
    const repo = entity === 'activity' ? 'activities' : 'equipment'
    const comments = [{ userId: 'u', text: 'hi', createdAt: '2027-01-05T10:00:00.000Z' }]
    await outbox.recordWrite({ entity, op: 'create', entityId: 'r1', projectId: 'p1', payload: { _id: 'r1', name: 'New' } })
    await outbox.recordWrite({ entity: 'issue', op: 'create', entityId: 'i1', projectId: 'p1', payload: { _id: 'i1' } })
    await outbox.recordWrite({ entity, op: 'update', entityId: 'r1', projectId: 'p1', payload: { issues: ['i1'], comments } })

    const repos = makeRepos()
    const report = await checkInProject({ repos })
    expect(report).toMatchObject({ applied: 2, review: 0, remaining: 0, failed: [] })
    expect(repos.calls).toEqual([
      [`${repo}.create`, { _id: 'r1', name: 'New' }],
      ['issues.create', { _id: 'i1' }],
      [`${repo}.update`, 'r1', { issues: ['i1'], comments }, { expectedVersion: 0 }],
    ])
  })

  it('keeps comments and links queued when the connection drops after the create', async () => {
    await outbox.recordWrite({ entity: 'activity', op: 'create', entityId: 'a1', projectId: 'p1', payload: { _id: 'a1', name: 'New', issues: ['i1'] } })
    const down = makeRepos({ activities: { update: async () => { throw new Error('Network Error') } } })
    expect(await checkInProject({ repos: down })).toMatchObject({ aborted: true, remaining: 1 })
    const repos = makeRepos()
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, remaining: 0 })
    expect(repos.calls).toEqual([['activities.update', 'a1', { issues: ['i1'] }, { expectedVersion: 0 }]])
  })

  it('creates records before the edits that link to them', async () => {
    await outbox.enqueue({ entity: 'activity', op: 'update', entityId: 'a1', projectId: 'p1', payload: { issues: ['i1'] }, expectedVersion: 1 })
    await outbox.enqueue({ entity: 'issue', op: 'create', entityId: 'i1', projectId: 'p1', payload: { equipmentIds: ['e1'] } })
    await outbox.enqueue({ entity: 'equipment', op: 'create', entityId: 'e1', projectId: 'p1', payload: {} })
    const repos = makeRepos()
    await checkInProject({ repos })
    expect(repos.calls.map((c: any) => c[0])).toEqual(['equipment.create', 'issues.create', 'activities.update'])
  })

  // A server holding one record, with the same version check as the backend.
  function server(entity: string, record: any) {
    const state = { record, sent: [] as any[], created: [] as any[] }
    const notFound = () => { const e: any = new Error('gone'); e.response = { status: 404, data: {} }; return e }
    const repos = makeRepos({
      [entity]: {
        get: async () => { if (!state.record) throw notFound(); return state.record },
        update: async (_id: string, payload: any, opts: any) => {
          if (!state.record) throw notFound()
          if (opts.expectedVersion !== state.record.__v) return { ok: false, conflict: true, current: state.record, currentVersion: state.record.__v }
          state.sent.push(payload)
          state.record = { ...state.record, ...payload, __v: state.record.__v + 1 }
          return { ok: true }
        },
        create: async (payload: any) => { state.created.push(payload); state.record = { ...payload, __v: 0 }; return state.record },
        remove: async () => { state.record = null },
      },
    })
    return { state, repos }
  }
  const edit = (payload: any, base: any, over = {}) => outbox.enqueue({ entity: 'issue', op: 'update', entityId: 'i1', projectId: 'p1', payload, base, expectedVersion: 1, ...over })

  it('combines an edit with a teammate\'s change to another field', async () => {
    await edit({ title: 'mine', status: 'Open' }, { title: 'old', status: 'Open' })
    const { state, repos } = server('issues', { _id: 'i1', __v: 5, title: 'old', status: 'Closed' })
    const report = await checkInProject({ repos })
    expect(report).toMatchObject({ applied: 1, merged: 1, review: 0, remaining: 0 })
    expect(state.sent).toEqual([{ title: 'mine' }])
    expect(state.record).toMatchObject({ title: 'mine', status: 'Closed' })
  })

  it('overwrites nothing on a clash until the user has chosen', async () => {
    await edit({ title: 'mine' }, { title: 'old' })
    const { state, repos } = server('issues', { _id: 'i1', __v: 5, title: 'theirs' })
    expect(await checkInProject({ repos })).toMatchObject({ applied: 0, review: 1, remaining: 1 })
    expect(state.sent).toEqual([])

    const [op] = await outbox.all()
    if (op.review?.kind !== 'fields') throw new Error('expected a field review')
    const [c] = op.review.conflicts
    await outbox.save({ ...op, choices: { [c.path]: { pick: 'mine', seen: c.seen } } })
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, review: 0, remaining: 0 })
    expect(state.record.title).toBe('mine')
  })

  it('keeps the edit when the record was deleted, and can create it again', async () => {
    await edit({ title: 'mine' }, { title: 'old', description: 'd', number: 7, __v: 1 })
    const { state, repos } = server('issues', null)
    expect(await checkInProject({ repos })).toMatchObject({ review: 1, remaining: 1 })
    const [op] = await outbox.all()
    expect(op.review).toEqual({ kind: 'deleted' })
    await restoreDeleted(op)
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, remaining: 0 })
    expect(state.created).toEqual([{ title: 'mine', description: 'd', _id: 'i1', projectId: 'p1' }])
  })

  it('can leave a deleted record deleted, dropping its photos', async () => {
    await edit({ title: 'mine' }, { title: 'old' })
    await db.photos.put({ localId: 'l1', system: 'azure', entityType: 'Issue', entityId: 'i1' })
    const { repos } = server('issues', null)
    expect(await checkInProject({ repos })).toMatchObject({ review: 1, remaining: 2, photosUploaded: 0, photosFailed: 0 })
    await dropOp((await outbox.all())[0])
    expect(await checkInProject({ repos })).toMatchObject({ remaining: 0 })
  })

  it('asks before deleting something a teammate has changed', async () => {
    const del = { op: 'delete' as const, payload: undefined }
    await edit(undefined, { title: 'old' }, del)
    const { state, repos } = server('issues', { _id: 'i1', __v: 2, title: 'theirs', updatedAt: 't1' })
    expect(await checkInProject({ repos })).toMatchObject({ review: 1 })
    expect(state.record).toBeTruthy()
    await confirmDelete((await outbox.all())[0])
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, remaining: 0 })
    expect(state.record).toBeNull()
    // Already gone: nothing left to do.
    await edit(undefined, { title: 'old' }, del)
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, remaining: 0 })
  })

  it('does not lose edits made after a create whose answer never arrived', async () => {
    await outbox.recordWrite({ entity: 'issue', op: 'create', entityId: 'i1', projectId: 'p1', payload: { _id: 'i1', title: 'first' } })
    const { state, repos } = server('issues', null)
    const create = repos.issues.create
    repos.issues.create = async (p: any) => { await create(p); throw new Error('Network Error') }
    expect((await checkInProject({ repos })).aborted).toBe(true)
    await outbox.recordWrite({ entity: 'issue', op: 'update', entityId: 'i1', projectId: 'p1', payload: { title: 'second' } })
    expect(await checkInProject({ repos })).toMatchObject({ applied: 1, remaining: 0 })
    expect(state.created).toHaveLength(1)
    expect(state.record.title).toBe('second')
  })

  it('compares actions too, which have no version check on the server', async () => {
    await edit({ title: 'mine' }, { title: 'old' }, { entity: 'action' })
    const { state, repos } = server('actions', { _id: 'i1', __v: 0, title: 'theirs' })
    expect(await checkInProject({ repos })).toMatchObject({ review: 1 })
    expect(state.sent).toEqual([])
  })

  it('aborts on a connectivity error, leaving the failing op queued', async () => {
    await outbox.enqueue({ entity: 'issue', op: 'create', entityId: 'i1', projectId: 'p1', payload: {} })
    await outbox.enqueue({ entity: 'issue', op: 'create', entityId: 'i2', projectId: 'p1', payload: {} })

    const repos = makeRepos({
      issues: {
        create: async () => { throw new Error('Network Error') }, // no `.response`
      },
    })

    const report = await checkInProject({ repos })

    expect(report.aborted).toBe(true)
    expect(report.applied).toBe(0)
    expect(report.remaining).toBe(2)
    expect(await outbox.count()).toBe(2)
  })

  it('records a server rejection (4xx) and keeps the op queued, continuing', async () => {
    await outbox.enqueue({ entity: 'issue', op: 'create', entityId: 'bad', projectId: 'p1', payload: {} })
    await outbox.enqueue({ entity: 'activity', op: 'delete', entityId: 'a1', projectId: 'p1' })

    const repos = makeRepos({
      issues: {
        create: async () => { const e: any = new Error('Bad Request'); e.response = { status: 400, data: { error: 'invalid' } }; throw e },
      },
    })

    const report = await checkInProject({ repos })

    expect(report.applied).toBe(1) // the activity delete still applied
    expect(report.failed).toEqual([{ entity: 'issue', op: 'create', entityId: 'bad', error: 'invalid' }])
    expect(report.remaining).toBe(1) // failed issue op stays queued
    expect((await outbox.all())[0].error).toBe('invalid')
  })
})

describe('checkoutProject', () => {
  beforeEach(resetDb)

  it('hydrates local tables and writes checkout meta', async () => {
    const repos = makeRepos({
      activities: { list: async () => [{ _id: 'a1', projectId: 'p1' }] },
      issues: { list: async () => ({ items: [{ _id: 'i1', projectId: 'p1' }] }) }, // paginated shape
      equipment: { listByProject: async () => [{ _id: 'e1', projectId: 'p1' }] },
      actions: { list: async () => [{ _id: 'ac1', projectId: 'p1', activityId: 'a1' }] },
    })

    const summary = await checkoutProject('p1', { repos })

    expect(summary).toMatchObject({ projectId: 'p1', activities: 1, issues: 1, equipment: 1, actions: 1 })
    expect(await db.activities.count()).toBe(1)
    expect(await db.issues.count()).toBe(1)
    expect(await db.equipment.count()).toBe(1)
    expect(await db.actions.count()).toBe(1)
    expect((await db.meta.get('checkout'))?.projectId).toBe('p1')
  })

  it('copies every issue of a large project', async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ _id: `i${i}`, projectId: 'p1' }))
    const repos = makeRepos({ issues: { list: async ({ page, perPage }: any) => ({ items: all.slice((page - 1) * perPage, page * perPage), total: 450 }), get: undefined } })
    expect((await checkoutProject('p1', { repos })).issues).toBe(450)
    expect(await db.issues.count()).toBe(450)
  })
})
