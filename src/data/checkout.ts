// Checkout / check-in engine (offline Phase 1 — see docs/offline_phase1_design.md).
//
//  - checkoutProject(): pull a project's equipment, activities (+ actions), issues,
//    spaces, systems, tasks and templates into IndexedDB for offline use.
//  - checkInProject(): replay the outbox back through the repositories. Edits
//    are merged with what teammates changed meanwhile (merge.ts); a real clash
//    stays queued as `op.review` until the user answers it.
//  - discardCheckout(): drop all local data + queued edits.
//
// Repositories are injectable (`opts.repos`) so the engine is unit-testable
// without a network. Defaults to the real repositories.
import { db, type OutboxOp, type OpReview, type CheckoutMeta } from './db'
import { outbox } from './outbox'
import { mergeRecord, changedSince } from './merge'
import { setReplaying } from './offlineGate'
import { syncPendingPhotos, pendingPhotoCount, removePhotosFor } from './offlinePhotos'
import activitiesRepository from './activitiesRepository'
import issuesRepository from './issuesRepository'
import equipmentRepository from './equipmentRepository'
import actionsRepository from './actionsRepository'
import spacesRepository, { withProjectId } from './spacesRepository'
import systemsRepository from './systemsRepository'
import tasksRepository from './tasksRepository'
import templatesRepository from './templatesRepository'

export interface CheckInRepos {
  activities: any
  issues: any
  equipment: any
  actions: any
  spaces?: any
  systems?: any
  tasks?: any
  templates?: any
}

const defaultRepos: CheckInRepos = {
  activities: activitiesRepository,
  issues: issuesRepository,
  equipment: equipmentRepository,
  actions: actionsRepository,
  spaces: spacesRepository,
  systems: systemsRepository,
  tasks: tasksRepository,
  templates: templatesRepository,
}

function repoFor(entity: string, repos: CheckInRepos): any {
  switch (entity) {
    case 'activity': return repos.activities
    case 'issue': return repos.issues
    case 'equipment': return repos.equipment
    case 'action': return repos.actions
    case 'space': return repos.spaces
    case 'system': return repos.systems
    case 'task': return repos.tasks
    default: throw new Error(`Unknown entity type: ${entity}`)
  }
}

// Pull full detail records (equipment components, activity/issue photos,
// comments) so offline edit pages aren't missing the heavier fields the list
// endpoints omit. Bounded concurrency keeps checkout from opening hundreds of
// sockets at once; any record whose detail fetch fails keeps its lighter list
// payload. `fetchOne` is optional so injected test repos without a get() simply
// skip hydration.
async function hydrateFullRecords(
  list: any[],
  fetchOne: ((id: string) => Promise<any>) | undefined,
  limit = 6,
): Promise<any[]> {
  if (!Array.isArray(list) || !list.length || typeof fetchOne !== 'function') return list || []
  const out = new Array(list.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < list.length) {
      const idx = cursor++
      const base = list[idx]
      const id = String(base?._id || base?.id || '')
      if (!id) { out[idx] = base; continue }
      try {
        const full = await fetchOne(id)
        out[idx] = full ? { ...base, ...full } : base
      } catch (e) {
        out[idx] = base
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, () => worker()))
  return out
}

// ---- Checkout (hydrate local store) -------------------------------------

// The issues endpoint answers at most 200 at a time.
async function listAllIssues(repos: CheckInRepos, projectId: string): Promise<any[]> {
  const perPage = 200
  const byId = new Map<string, any>()
  for (let page = 1; ; page++) {
    const res = await repos.issues.list({ projectId, page, perPage })
    if (Array.isArray(res)) return res
    const items = Array.isArray(res?.items) ? res.items : []
    for (const it of items) byId.set(String(it._id || it.id), it)
    if (items.length < perPage) return [...byId.values()]
  }
}

// The records added to checkout later. Someone's role or plan may not include
// them; that must not keep the rest from being checked out.
async function fetchExtras(repos: CheckInRepos, projectId: string) {
  const load = async (fn?: () => Promise<any[]>): Promise<any[]> => {
    try {
      return (await fn?.()) || []
    } catch (e: any) {
      if (e?.response?.status === 403) return []
      throw e
    }
  }
  const [spaces, systems, tasks, templates] = await Promise.all([
    load(repos.spaces && (() => repos.spaces.listByProject(projectId, { details: true }))),
    load(repos.systems && (() => repos.systems.listByProject(projectId))),
    load(repos.tasks && (() => repos.tasks.listAll(projectId))),
    load(repos.templates && (() => repos.templates.listByProject(projectId, { details: true }))),
  ])
  return { spaces: spaces.map(withProjectId), systems, tasks, templates }
}

type Extras = Awaited<ReturnType<typeof fetchExtras>>

// Call inside a transaction on these tables.
async function saveExtras(projectId: string, extras: Extras): Promise<Record<string, number>> {
  const saved: Record<string, number> = {}
  for (const [name, rows] of Object.entries(extras) as Array<[keyof Extras, any[]]>) {
    await db[name].where('projectId').equals(projectId).delete()
    if (rows.length) await db[name].bulkPut(rows)
    saved[name] = rows.length
  }
  return saved
}

/** Complete a checkout made by an app version that saved fewer kinds of records. Needs the network. */
export async function completeCheckout(opts: { repos?: CheckInRepos } = {}): Promise<boolean> {
  const meta = await db.meta.get('checkout')
  if (!meta || meta.saved) return false
  const extras = await fetchExtras(opts.repos || defaultRepos, meta.projectId)
  return db.transaction('rw', [db.spaces, db.systems, db.tasks, db.templates, db.activities, db.issues, db.equipment, db.actions, db.meta], async () => {
    const now = await db.meta.get('checkout')
    if (!now || now.saved || now.projectId !== meta.projectId) return false
    const saved: Record<string, number> = {}
    for (const name of ['equipment', 'activities', 'issues', 'actions'] as const) saved[name] = await db[name].where('projectId').equals(meta.projectId).count()
    Object.assign(saved, await saveExtras(meta.projectId, extras))
    await db.meta.put({ ...now, saved })
    return true
  })
}

export interface CheckoutSummary {
  projectId: string
  activities: number
  issues: number
  equipment: number
  actions: number
  spaces: number
  systems: number
  tasks: number
  templates: number
}

export interface CheckoutGrantMeta {
  deviceId?: string
  grant?: string
  grantExpiresAt?: number
}

export async function checkoutProject(
  projectId: string,
  opts: { repos?: CheckInRepos; grant?: CheckoutGrantMeta } = {},
): Promise<CheckoutSummary> {
  const repos = opts.repos || defaultRepos

  // A project's plan may disable a feature (e.g. activities on the basic tier),
  // whose list endpoint then returns 403 FEATURE_NOT_IN_PLAN. That's an expected
  // "no such data" signal, not a checkout failure — treat it as an empty set.
  // Any other error still aborts the checkout.
  const hydrate = async (fn: () => Promise<any>): Promise<any> => {
    try {
      return await fn()
    } catch (e: any) {
      if (e?.response?.status === 403 && e?.response?.data?.code === 'FEATURE_NOT_IN_PLAN') return []
      throw e
    }
  }

  const [activities, issues, equipment, extras] = await Promise.all([
    hydrate(() => repos.activities.list({ projectId })),
    hydrate(() => listAllIssues(repos, projectId)),
    hydrate(() => repos.equipment.listByProject(projectId)),
    fetchExtras(repos, projectId),
  ])
  // Upgrade the light list payloads to full detail records for offline use.
  const [fullActivities, fullIssues, fullEquipment] = await Promise.all([
    hydrateFullRecords(activities || [], repos.activities?.get ? (id: string) => repos.activities.get(id, { includePhotos: true }) : undefined),
    hydrateFullRecords(issues, repos.issues?.get ? (id: string) => repos.issues.get(id) : undefined),
    hydrateFullRecords(equipment || [], repos.equipment?.get ? (id: string) => repos.equipment.get(id, { includePhotos: true }) : undefined),
  ])

  // Actions are sub-records of each activity.
  const actionLists = await Promise.all(
    (activities || []).map((a: any) =>
      repos.actions.list(String(a._id || a.id), projectId).catch(() => [])),
  )
  const actions = actionLists.flat()

  const counts = {
    activities: activities?.length || 0,
    issues: issues?.length || 0,
    equipment: equipment?.length || 0,
    actions: actions?.length || 0,
    spaces: extras.spaces.length,
    systems: extras.systems.length,
    tasks: extras.tasks.length,
    templates: extras.templates.length,
  }

  await db.transaction('rw', [db.activities, db.issues, db.equipment, db.actions, db.spaces, db.systems, db.tasks, db.templates, db.meta], async () => {
    // Replace any prior copy of this project's data.
    await db.activities.where('projectId').equals(projectId).delete()
    await db.issues.where('projectId').equals(projectId).delete()
    await db.equipment.where('projectId').equals(projectId).delete()
    await db.actions.where('projectId').equals(projectId).delete()
    if (fullActivities?.length) await db.activities.bulkPut(fullActivities)
    if (fullIssues?.length) await db.issues.bulkPut(fullIssues)
    if (fullEquipment?.length) await db.equipment.bulkPut(fullEquipment)
    if (actions?.length) await db.actions.bulkPut(actions)
    await saveExtras(projectId, extras)
    await db.meta.put({
      key: 'checkout',
      projectId,
      checkedOutAt: Date.now(),
      deviceId: opts.grant?.deviceId,
      grant: opts.grant?.grant,
      grantExpiresAt: opts.grant?.grantExpiresAt,
      saved: counts,
    })
  })

  return { projectId, ...counts }
}

// ---- Check-in (replay outbox) -------------------------------------------

export interface CheckInFailure {
  entity: string
  op: string
  entityId: string
  error: string
}

export interface CheckInReport {
  applied: number
  merged: number // of those, combined with a teammate's changes
  review: number // waiting for the user's decision
  failed: CheckInFailure[]
  remaining: number // ops still queued after this run (outbox + pending photos)
  aborted: boolean // true if we stopped early (connectivity lost mid-sync)
  photosUploaded?: number
  photosFailed?: number
}

type Outcome = { merged?: boolean; review?: OpReview; next?: OutboxOp }

const isGone = (e: any) => e?.response?.status === 404

async function fetchCurrent(repo: any, id: string): Promise<any> {
  try {
    return (await repo.get(id, { includePhotos: true })) || null
  } catch (e) {
    if (isGone(e)) return null
    throw e
  }
}

// Combine the edit with what the server has now and send only what differs.
async function mergeAndSend(op: OutboxOp, repo: any): Promise<Outcome> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const theirs = await fetchCurrent(repo, op.entityId)
    if (!theirs) return { review: { kind: 'deleted' } }
    const { changes, conflicts } = mergeRecord(op.base, op.payload, theirs, op.choices)
    if (conflicts.length) return { review: { kind: 'fields', conflicts } }
    if (!Object.keys(changes).length) return { merged: true }
    const res = await repo.update(op.entityId, changes, { expectedVersion: theirs.__v })
    if (!res?.conflict) return { merged: true }
  }
  // Someone is saving this record right now.
  const busy: any = new Error('This record is being edited by someone else. Try checking in again.')
  busy.response = { status: 409, data: { error: busy.message } }
  throw busy
}

// New records go first, in the order they can refer to each other, so that edits
// linking to them (coalesced into an older queue entry) find them on the server.
const CREATE_ORDER = ['space', 'system', 'equipment', 'activity', 'action', 'issue', 'task']

// The server doesn't keep a reliable version of these, so compare the contents instead.
const COMPARED = new Set(['action', 'space', 'system', 'task'])
function inSendOrder(ops: OutboxOp[]): OutboxOp[] {
  const rank = (op: OutboxOp) => (op.op === 'create' ? CREATE_ORDER.indexOf(op.entity) : CREATE_ORDER.length)
  return [...ops].sort((a, b) => rank(a) - rank(b) || (a.id ?? 0) - (b.id ?? 0))
}

// Creating a record ignores its comments and linked issues, and the issues may
// not exist yet. They are sent afterwards, as an edit of the new record.
function splitCreate(op: OutboxOp): { record: any; next?: OutboxOp } {
  if (op.entity === 'issue') return { record: op.payload }
  const { comments, issues, ...record } = op.payload || {}
  const late = Object.fromEntries(Object.entries({ comments, issues }).filter(([, v]) => Array.isArray(v) && v.length))
  if (!Object.keys(late).length) return { record }
  return {
    record,
    next: {
      id: op.id, entity: op.entity, op: 'update', entityId: op.entityId, projectId: op.projectId, createdAt: op.createdAt,
      payload: late, base: { ...record, comments: [], issues: [] },
    },
  }
}

async function replayOp(op: OutboxOp, repos: CheckInRepos): Promise<Outcome> {
  const repo = repoFor(op.entity, repos)

  if (op.op === 'create') {
    const { record, next } = splitCreate(op)
    if (op.attempted) {
      // The earlier attempt may have landed, before later edits were added.
      const theirs = await fetchCurrent(repo, op.entityId)
      if (theirs) {
        const outcome = await mergeAndSend({ ...op, payload: record }, repo)
        return outcome.review ? outcome : { ...outcome, next }
      }
    }
    Object.assign(op, { attempted: true, base: record })
    await outbox.save(op)
    await repo.create(record)
    return { next }
  }

  if (op.op === 'delete') {
    const theirs = await fetchCurrent(repo, op.entityId)
    if (!theirs) return {}
    const seen = `${theirs.__v}/${theirs.updatedAt}`
    const agreed = op.choices?.delete?.seen === seen
    // Without a version (older queue entries) there is nothing to compare.
    const changed = COMPARED.has(op.entity) && op.base
      ? changedSince(op.base, theirs)
      : typeof op.expectedVersion === 'number' && op.expectedVersion !== theirs.__v
    if (changed && !agreed) return { review: { kind: 'changed', seen } }
    await repo.remove(op.entityId, op.projectId)
    return {}
  }

  if (COMPARED.has(op.entity) || typeof op.expectedVersion !== 'number' || op.choices || op.review) return mergeAndSend(op, repo)
  try {
    const res = await repo.update(op.entityId, op.payload, { expectedVersion: op.expectedVersion })
    return res?.conflict ? await mergeAndSend(op, repo) : {}
  } catch (e) {
    if (isGone(e)) return { review: { kind: 'deleted' } }
    throw e
  }
}

const PHOTO_REPOS: Record<string, keyof CheckInRepos> = { issue: 'issues', activity: 'activities', action: 'actions', equipment: 'equipment', space: 'spaces', system: 'systems', template: 'templates' }

export async function checkInProject(opts: { repos?: CheckInRepos } = {}): Promise<CheckInReport> {
  const repos = opts.repos || defaultRepos
  const ops = inSendOrder(await outbox.all())
  const report: CheckInReport = { applied: 0, merged: 0, review: 0, failed: [], remaining: 0, aborted: false }

  // Force every replayed op onto the network (never the local fallback) for the
  // whole check-in. See offlineGate.useLocal / shouldFallBackToLocal.
  setReplaying(true)
  const again = new Set<OutboxOp>()
  try {
    for (const op of ops) {
      try {
        const outcome = await replayOp(op, repos)
        if (outcome.review) {
          await outbox.save({ ...op, review: outcome.review, error: undefined })
          report.review++
          continue
        }
        if (outcome.next) {
          await outbox.save(outcome.next)
          ops.push(outcome.next)
          continue
        }
        await outbox.remove(op.id!)
        report.applied++
        if (outcome.merged) report.merged++
      } catch (e: any) {
        if (!e?.response) {
          // No HTTP response => connectivity lost. Stop; queued ops remain for
          // the next attempt.
          report.aborted = true
          break
        }
        // Spaces moved around may only fit once the others have moved.
        if (op.entity === 'space' && op.op === 'update' && !again.has(op)) {
          again.add(op)
          ops.push(op)
          continue
        }
        // Server rejected (4xx/5xx). Keep the op queued with the reason.
        const error = e?.response?.data?.error || e?.message || 'Request failed'
        await outbox.save({ ...op, review: undefined, error })
        report.failed.push({ entity: op.entity, op: op.op, entityId: op.entityId, error })
      }
    }

    // Photos go last, so a record created offline exists by now. Photos of a
    // record that wasn't created, or was deleted, wait with it.
    if (!report.aborted) {
      const waiting = (await outbox.all()).filter((o) => o.op === 'create' || o.review?.kind === 'deleted')
      const photoRes = await syncPendingPhotos({
        hold: new Set(waiting.map((o) => o.entityId)),
        exists: async (entityType, entityId) => {
          const repo = repos[PHOTO_REPOS[String(entityType).toLowerCase()]]
          return repo?.get ? Boolean(await fetchCurrent(repo, entityId)) : true
        },
      })
      report.photosUploaded = photoRes.uploaded
      report.photosFailed = photoRes.failed
    }
  } finally {
    setReplaying(false)
  }

  // `remaining` gates the caller's lock-release/discard; count both queues so a
  // failed photo upload doesn't drop the checkout with photos still pending.
  report.remaining = (await outbox.count()) + (await pendingPhotoCount())
  return report
}

// ---- Answers from the review screen --------------------------------------

/** Forget one queued change, and the photos that depend on it. */
export async function dropOp(op: OutboxOp): Promise<void> {
  await outbox.remove(op.id!)
  if (op.op === 'create' || op.review?.kind === 'deleted') await removePhotosFor(op.entityId)
}

/** Create a record again that was deleted on the server, with the local edits. */
export async function restoreDeleted(op: OutboxOp): Promise<void> {
  const full: any = { ...(op.base || {}), ...(op.payload || {}) }
  const { photos: _p, attachments: _a, logs: _l, __v: _v, ...record } = full
  if (op.entity === 'issue') delete record.number // the server numbers issues
  await outbox.save({
    id: op.id, entity: op.entity, op: 'create', entityId: op.entityId, projectId: op.projectId, createdAt: op.createdAt,
    payload: { ...record, _id: op.entityId, projectId: op.projectId },
  })
}

/** Delete a record even though someone changed it meanwhile. */
export async function confirmDelete(op: OutboxOp): Promise<void> {
  if (op.review?.kind !== 'changed') return
  await outbox.save({ ...op, choices: { delete: { pick: 'mine', seen: op.review.seen } } })
}

// ---- Misc ---------------------------------------------------------------

export async function getCheckoutMeta(): Promise<CheckoutMeta | undefined> {
  return db.meta.get('checkout')
}

// Drop all local data and queued edits (e.g. after a clean check-in, or to
// abandon offline changes).
export async function discardCheckout(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((t) => t.clear()))
  })
}
