import { describe, it, expect } from 'vitest'
import { mergeRecord, same } from '../../src/data/merge'

const q = (number: number, question_text: string, answer = '') => ({ number, question_text, answer })
const section = (questions: any[], extra = {}) => ({ number: 1, title: 'Installation', questions, ...extra })
const clone = (v: any) => JSON.parse(JSON.stringify(v))

describe('mergeRecord', () => {
  it('keeps edits to different fields, sending only what the server lacks', () => {
    const r = mergeRecord({ title: 'AHU', status: 'Set' }, { title: 'AHU', status: 'Installed' }, { title: 'Lobby AHU', status: 'Set', __v: 4 })
    expect(r).toEqual({ changes: { status: 'Installed' }, conflicts: [] })
  })

  it('has nothing to send when both sides made the same change', () => {
    expect(mergeRecord({ status: 'Set' }, { status: 'Installed' }, { status: 'Installed' })).toEqual({ changes: {}, conflicts: [] })
  })

  it('reports a clash and applies the choice, until the server value moves', () => {
    const [base, mine, theirs] = [{ status: 'Set' }, { status: 'Installed' }, { status: 'Tested' }]
    const [c] = mergeRecord(base, mine, theirs).conflicts
    expect(c).toMatchObject({ path: 'status', label: 'Status', mine: 'Installed', theirs: 'Tested' })
    const pick = (p: any) => ({ status: { pick: p, seen: c.seen } })
    expect(mergeRecord(base, mine, theirs, pick('mine'))).toEqual({ changes: { status: 'Installed' }, conflicts: [] })
    expect(mergeRecord(base, mine, theirs, pick('theirs'))).toEqual({ changes: {}, conflicts: [] })
    expect(mergeRecord(base, mine, { status: 'Operational' }, pick('mine')).conflicts).toHaveLength(1)
  })

  it('combines answers to different checklist questions', () => {
    const base = { checklists: [section([q(1, 'Level'), q(2, 'Filters'), q(3, 'Labels')])] }
    const mine = clone(base); mine.checklists[0].questions[0].answer = 'yes'
    const theirs = clone(base); theirs.checklists[0].questions[2].answer = 'no'
    const r = mergeRecord(base, mine, theirs)
    expect(r.conflicts).toEqual([])
    expect(r.changes.checklists[0].questions.map((x: any) => x.answer)).toEqual(['yes', '', 'no'])
  })

  it('names the question when both answered it differently', () => {
    const base = { checklists: [section([q(1, 'Level')])] }
    const r = mergeRecord(base, { checklists: [section([q(1, 'Level', 'yes')])] }, { checklists: [section([q(1, 'Level', 'no')])] })
    expect(r.conflicts).toHaveLength(1)
    expect(r.conflicts[0]).toMatchObject({ label: 'Checklists › Installation › Questions › Level › Answer', mine: 'yes', theirs: 'no' })
  })

  it('keeps questions added on both sides and renumbers them', () => {
    const base = { checklists: [section([q(1, 'Level')])] }
    const r = mergeRecord(base, { checklists: [section([q(1, 'Level'), q(2, 'Mine')])] }, { checklists: [section([q(1, 'Level'), q(2, 'Theirs')])] })
    expect(r.conflicts).toEqual([])
    expect(r.changes.checklists[0].questions.map((x: any) => [x.number, x.question_text])).toEqual([[1, 'Level'], [2, 'Theirs'], [3, 'Mine']])
  })

  it('asks instead of guessing when a list was reordered', () => {
    const base = { checklists: [section([q(1, 'A'), q(2, 'B')])] }
    const mine = { checklists: [section([q(1, 'A', 'yes'), q(2, 'B')])] }
    const theirs = { checklists: [section([q(1, 'B'), q(2, 'A')])] }
    expect(mergeRecord(base, mine, theirs).conflicts.map((c) => c.path)).toEqual(['checklists/0/questions'])
  })

  it('matches components and attributes by id or key', () => {
    const base = { attributes: [{ key: 'Make', value: '' }, { key: 'HP', value: '5' }], components: [{ id: 'a', tag: 'SF' }, { id: 'b', tag: 'RF' }] }
    const mine = { attributes: [{ key: 'Make', value: 'Trane' }, { key: 'HP', value: '5' }], components: [{ id: 'a', tag: 'SF' }] }
    const theirs = { attributes: [{ key: 'Make', value: '', _id: 'x' }, { key: 'HP', value: '7.5', _id: 'y' }], components: [{ id: 'a', tag: 'SF-1' }, { id: 'b', tag: 'RF' }, { id: 'c', tag: 'CC' }] }
    const r = mergeRecord(base, mine, theirs)
    expect(r.conflicts).toEqual([])
    expect(r.changes.attributes.map((a: any) => a.value)).toEqual(['Trane', '7.5'])
    expect(r.changes.components.map((c: any) => c.tag)).toEqual(['SF-1', 'CC']) // RF removed here, unchanged there
  })

  it('asks when one side removed what the other changed', () => {
    const base = { components: [{ id: 'a', tag: 'SF' }, { id: 'b', tag: 'RF' }] }
    const r = mergeRecord(base, { components: [{ id: 'a', tag: 'SF' }] }, { components: [{ id: 'a', tag: 'SF' }, { id: 'b', tag: 'RF-1' }] })
    expect(r.conflicts).toHaveLength(1)
    expect(r.conflicts[0].mine).toBeUndefined()
  })

  it('combines tags and linked ids', () => {
    const r = mergeRecord({ labels: ['a', 'b'] }, { labels: ['b', 'mine'] }, { labels: ['a', 'b', 'theirs'] })
    expect(r.changes.labels).toEqual(['b', 'mine', 'theirs'])
  })

  it('never sends versions, photos or logs, and asks about everything without a base', () => {
    const r = mergeRecord(undefined, { __v: 1, photos: [1], logs: [1], issuesCount: 2, title: 'x' }, { title: 'y' })
    expect(r.conflicts.map((c) => c.path)).toEqual(['title'])
    expect(r.changes).toEqual({})
  })
})

describe('same', () => {
  it('ignores differences that are only in storage', () => {
    expect(same('', null)).toBe(true)
    expect(same([], undefined)).toBe(true)
    expect(same('2027-01-05', '2027-01-05T00:00:00.000Z')).toBe(true)
    expect(same({ _id: 'x', title: 'Roof' }, 'x')).toBe(true)
    expect(same(5, '5')).toBe(true)
    expect(same(false, '')).toBe(false)
    expect(same('yes', 'no')).toBe(false)
  })
})

describe('mergeRecord with comments', () => {
  const at = (n: number) => `2027-01-0${n}T10:00:00.000Z`
  const c = (n: number, text: string, extra = {}) => ({ _id: `c${n}`, userId: 'ann', text, createdAt: at(n), ...extra })
  const written = (n: number, text: string) => ({ userId: 'ann', text, createdAt: at(n) }) // offline: no id yet
  const run = (b: any[], m: any[], t: any[], choices = {}) => mergeRecord({ comments: b }, { comments: m }, { comments: t }, choices)
  const texts = (r: any) => r.changes.comments?.map((x: any) => (x.removed ? `-${x._id}` : x.text))

  it('keeps additions, edits and removals of both sides apart', () => {
    const r = run(
      [c(1, 'one'), c(2, 'two'), c(3, 'three')],
      [c(2, 'two, edited'), c(3, 'three'), written(6, 'mine'), { _id: 'c1', removed: true }],
      [c(1, 'one'), c(2, 'two'), c(5, 'theirs')], // a teammate removed c3
    )
    expect(r.conflicts).toEqual([])
    expect(texts(r)).toEqual(['two, edited', 'theirs', 'mine', '-c1'])
  })

  it('handles issue comments, which are saved without ids', () => {
    const r = run([c(1, 'one'), c(2, 'two')], [written(2, 'two'), written(6, 'mine')], [c(1, 'one', { _id: 'x1' }), c(2, 'two', { _id: 'x2' }), c(5, 'theirs')])
    expect(r.conflicts).toEqual([])
    expect(texts(r)).toEqual(['two', 'theirs', 'mine'])
  })

  it('has nothing to send when the comment already arrived', () => {
    expect(run([], [written(6, 'mine')], [c(6, 'mine')])).toEqual({ changes: {}, conflicts: [] })
  })

  it('asks when a comment edited here was removed or edited there', () => {
    const [b, m] = [[c(1, 'one')], [c(1, 'one, edited')]]
    const [gone] = run(b, m, []).conflicts
    expect(gone).toMatchObject({ mine: 'one, edited', theirs: undefined })
    const kept = run(b, m, [], { [gone.path]: { pick: 'mine', seen: gone.seen } })
    expect(kept.changes.comments).toEqual([written(1, 'one, edited')]) // no old id: it is posted again
    expect(run(b, m, [], { [gone.path]: { pick: 'theirs', seen: gone.seen } }).changes).toEqual({})
    expect(run(b, m, [c(1, 'other')]).conflicts[0]).toMatchObject({ mine: 'one, edited', theirs: 'other' })
  })

  it('asks before removing a comment that was edited meanwhile', () => {
    const args: [any[], any[], any[]] = [[c(1, 'one')], [{ _id: 'c1', removed: true }], [c(1, 'one, edited')]]
    const [q1] = run(...args).conflicts
    expect(q1).toMatchObject({ mine: undefined, theirs: 'one, edited' })
    expect(texts(run(...args, { [q1.path]: { pick: 'mine', seen: q1.seen } }))).toEqual(['-c1'])
  })
})

describe('rows whose database ids were renewed by a save', () => {
  const row = (_id: string | undefined, key: string, value: string) => ({ ...(_id ? { _id } : {}), key, value })
  const base = { attributes: [row('1', 'Area', '40'), row('2', 'Use', 'Lab')] }

  it('are not a change', () => {
    const mine = { attributes: [row(undefined, 'Area', '40'), row(undefined, 'Use', 'Lab')] }
    expect(mergeRecord(base, mine, { attributes: [row('8', 'Area', '40'), row('9', 'Use', 'Lab')] })).toEqual({ changes: {}, conflicts: [] })
  })

  it('still combine, and still clash on the same value', () => {
    const mine = { attributes: [row(undefined, 'Area', '45'), row(undefined, 'Use', 'Lab')] }
    expect(mergeRecord(base, mine, { attributes: [row('8', 'Area', '40'), row('9', 'Use', 'Office')] }))
      .toEqual({ changes: { attributes: [row('8', 'Area', '45'), row('9', 'Use', 'Office')] }, conflicts: [] })
    expect(mergeRecord(base, mine, { attributes: [row('8', 'Area', '50'), row('9', 'Use', 'Lab')] }).conflicts)
      .toMatchObject([{ label: 'Attributes › Area › Value', mine: '45', theirs: '50' }])
  })
})
