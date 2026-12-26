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
