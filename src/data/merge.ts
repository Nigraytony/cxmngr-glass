// Three-way merge for check-in (see src/data/README.md).
//
// Compares the record as it was before the offline edit (`base`), the offline
// edit (`mine`) and what the server has now (`theirs`), field by field and into
// lists such as checklist questions. A change made on one side only is kept.
// When both sides changed the same thing, it is reported and left for the user.

export type Pick = 'mine' | 'theirs'

export interface Choice {
  pick: Pick
  seen: string // the server value the user was shown; the choice expires if it moves
}

export interface FieldConflict {
  path: string // stable id, e.g. "checklists/0/questions/3/answer"
  label: string // e.g. "Checklists › Installation › Questions › Filters installed › Answer"
  mine: any
  theirs: any
  seen: string
}

export interface MergeResult {
  changes: Record<string, any> // top-level fields to send; empty when nothing is left to send
  conflicts: FieldConflict[]
}

// Bookkeeping, and media that is saved through its own endpoints.
const SKIP = new Set(['_id', 'id', '__v', 'projectId', 'project', 'parentChain', 'subSpaces', 'hiddenContent', 'createdAt', 'updatedAt', 'createdBy', 'logs', 'photos', 'attachments'])
const isSkipped = (key: string) => SKIP.has(key) || /Count$/.test(key)

const isObject = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isEmpty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T.*)?$/

/** Equal as far as a user is concerned: empty values match, "2027-01-05" matches its timestamp. */
export function same(a: any, b: any): boolean {
  if (a === b || (isEmpty(a) && isEmpty(b))) return true
  if (isEmpty(a) || isEmpty(b)) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]))
  }
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]))
  }
  // A linked record may be its id or the record itself.
  if (isObject(a) || isObject(b)) {
    const [obj, id] = isObject(a) ? [a, b] : [b, a]
    return obj._id != null && String(obj._id) === String(id)
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return false
  const [x, y] = [String(a), String(b)]
  if (DATE_RE.test(x) && DATE_RE.test(y) && (x.length === 10 || y.length === 10)) return x.slice(0, 10) === y.slice(0, 10)
  return x === y
}

export function fingerprint(v: any): string {
  return isEmpty(v) ? '' : JSON.stringify(v)
}

// ---- lists ---------------------------------------------------------------

const TEXT_FIELDS = ['title', 'question_text', 'name', 'step']
const textOf = (item: any) => TEXT_FIELDS.map((f) => String(item?.[f] ?? '').trim()).join('|')

function withoutId(item: any): any {
  if (!isObject(item) || !('_id' in item)) return item
  const { _id, ...rest } = item
  return rest
}

type Matcher = { kind: 'key'; field: string } | { kind: 'position' } | null

/** How items of the three lists can be matched up safely, or null if they can't. */
function matcherFor(base: any[], mine: any[], theirs: any[]): Matcher {
  const lists = [base, mine, theirs]
  if (!lists.every((l) => l.every(isObject))) return null
  for (const field of ['key', 'id', '_id']) {
    const unique = lists.every((l) => {
      const ids = l.map((x) => x[field])
      return ids.every((v) => !isEmpty(v)) && new Set(ids.map(String)).size === ids.length
    })
    if (!unique) continue
    // Generated ids are only useful if they survived saving.
    const known = new Set(base.map((x) => String(x[field])))
    const survived = (l: any[]) => !base.length || !l.length || l.some((x) => known.has(String(x[field])))
    if (survived(mine) && survived(theirs)) return { kind: 'key', field }
  }
  // Checklist sections, questions and test steps have no ids: match by position
  // while neither side removed, reordered or reworded what was there.
  const inPlace = (l: any[]) => l.length >= base.length && base.every((x, i) => textOf(x) === textOf(l[i]))
  return inPlace(mine) && inPlace(theirs) ? { kind: 'position' } : null
}

// ---- labels --------------------------------------------------------------

const LABELS: Record<string, string> = {
  functionalTests: 'Functional tests', fptSignatures: 'Test signatures', question_text: 'Question', cx_answer: 'Cx answer',
  descriptionHtml: 'Description', wbs: 'WBS', metaData: 'Metadata', spaceId: 'Space', systemId: 'System', activityId: 'Activity', assignedTo: 'Assigned to',
  rows: 'Steps', pass: 'Result', oprItemIds: 'OPR items',
}

function labelOf(field: string): string {
  if (LABELS[field]) return LABELS[field]
  const words = field.replace(/Ids?$/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function itemLabel(item: any, i: number): string {
  const text = TEXT_FIELDS.map((f) => item?.[f]).find((v) => !isEmpty(v)) || item?.key || item?.tag
  return text ? String(text).slice(0, 120) : `Item ${i + 1}`
}

/** Whether someone changed the record since `base` was read. */
export function changedSince(base: any, theirs: any): boolean {
  return Object.keys(base || {}).some((key) => !isSkipped(key) && !same(base[key], theirs?.[key]))
}

// ---- merge ---------------------------------------------------------------

export function mergeRecord(base: any, mine: any, theirs: any, choices: Record<string, Choice> = {}): MergeResult {
  const conflicts: FieldConflict[] = []

  function decide(m: any, t: any, path: string[], label: string[]): any {
    const id = path.join('/')
    const seen = fingerprint(t)
    const choice = choices[id]
    if (choice && choice.seen === seen) return choice.pick === 'mine' ? m : t
    conflicts.push({ path: id, label: label.join(' › '), mine: m, theirs: t, seen })
    return t
  }

  function mergeList(b: any[], m: any[], t: any[], path: string[], label: string[]): any {
    const plain = (l: any[]) => l.every((v) => !isObject(v) && !Array.isArray(v))
    if (plain(b) && plain(m) && plain(t)) {
      // Tags, linked ids: apply both sides' additions and removals.
      const has = (l: any[], v: any) => l.some((x) => String(x) === String(v))
      return [...m.filter((v) => has(t, v) || !has(b, v)), ...t.filter((v) => !has(m, v) && !has(b, v))]
    }
    const match = matcherFor(b, m, t)
    if (!match) return decide(m, t, path, label)

    // Saving a list gives its rows new database ids, which is no change to anyone.
    const mergeItem = (x: any, y: any, z: any, p: string[], l: string[]) => {
      if (match.kind === 'key' && match.field === '_id') return merge(x, y, z, p, l)
      const kept = merge(withoutId(x), withoutId(y), withoutId(z), p, l)
      const _id = z?._id ?? y?._id
      return isObject(kept) && _id !== undefined ? { ...kept, _id } : kept
    }

    if (match.kind === 'position') {
      const out = b.map((x, i) => mergeItem(x, m[i], t[i], [...path, String(i)], [...label, itemLabel(t[i], i)]))
      const added = [...t.slice(b.length), ...m.slice(b.length).filter((x) => !t.slice(b.length).some((y) => same(x, y)))]
      return [...out, ...added].map((x, i) => (typeof x?.number === 'number' && i >= b.length ? { ...x, number: i + 1 } : x))
    }

    const find = (l: any[], id: string) => l.find((x) => String(x[match.field]) === id)
    const ids = [...new Set([...m, ...t].map((x) => String(x[match.field])))]
    const out: any[] = []
    ids.forEach((id, i) => {
      const [x, y, z] = [find(b, id), find(m, id), find(t, id)]
      const kept = mergeItem(x, y, z, [...path, id], [...label, itemLabel(y || z, i)])
      if (kept !== undefined) out.push(kept)
    })
    return out
  }

  // Comments written offline have no id yet, so they are known by who wrote them
  // and when. Removing a comment takes a `{ _id, removed: true }` entry (backend-api/utils/comments.js).
  function mergeComments(b: any[], m: any[], t: any[], path: string[], label: string[]): any[] {
    const keyOf = (c: any) => (c.createdAt ? `${c.userId?._id || c.userId || ''}@${new Date(c.createdAt).getTime()}` : String(c._id || c.text))
    const byKey = (l: any[]) => new Map<string, any>(l.map((c) => [keyOf(c), c]))
    const markers = new Map<string, any>()
    for (const c of m.filter((x) => x.removed)) {
      const known = [...t, ...b].find((x) => String(x._id) === String(c._id))
      if (known) markers.set(keyOf(known), c)
    }
    const [before, ours, now] = [byKey(b), byKey(m.filter((x) => !x.removed)), byKey(t)]
    const textLabel = (c: any) => [...label, String(c.text || '').slice(0, 60)]
    const out: any[] = []
    const removed: any[] = []
    for (const [key, c] of now) {
      const [old, own] = [before.get(key), ours.get(key)]
      if (!own && (old || markers.has(key))) {
        const text = merge((old || c).text, undefined, c.text, [...path, key], textLabel(c))
        if (text !== undefined) out.push(c)
        else if (markers.has(key)) removed.push(markers.get(key))
        continue
      }
      const text = own ? merge(old?.text, own.text, c.text, [...path, key], textLabel(c)) : c.text
      out.push(text === c.text ? c : { ...c, text })
    }
    for (const [key, own] of ours) {
      if (now.has(key)) continue
      const old = before.get(key)
      if (!old) { out.push(own); continue }
      // Removed by someone else. An edited one can be posted again, as a new comment.
      const text = merge(old.text, own.text, undefined, [...path, key], textLabel(own))
      if (text === undefined) continue
      const { _id, ...again } = own
      out.push(again)
    }
    return [...out, ...removed]
  }

  function merge(b: any, m: any, t: any, path: string[], label: string[]): any {
    if (same(m, t) || same(m, b)) return t
    if (same(t, b)) return m
    if (Array.isArray(m) && Array.isArray(t) && (Array.isArray(b) || isEmpty(b))) {
      const combine = path.length === 1 && path[0] === 'comments' ? mergeComments : mergeList
      return combine(b || [], m, t, path, label)
    }
    if (isObject(m) && isObject(t) && isObject(b)) {
      const out: any = {}
      for (const k of new Set([...Object.keys(t), ...Object.keys(m)])) {
        const v = merge(b[k], m[k], t[k], [...path, k], [...label, labelOf(k)])
        if (v !== undefined) out[k] = v
      }
      return out
    }
    return decide(m, t, path, label)
  }

  const changes: Record<string, any> = {}
  for (const key of Object.keys(mine || {})) {
    if (isSkipped(key)) continue
    const value = merge(base?.[key], mine[key], theirs?.[key], [key], [labelOf(key)])
    if (!same(value, theirs?.[key])) changes[key] = value === undefined ? null : value
  }
  return { changes, conflicts }
}
