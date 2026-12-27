import { describe, expect, it } from 'vitest'
import { activityReportScope } from './gather'
import { assembleActivityReportModel } from './model'
import { issueSource } from '../../../utils/equipmentReport'

describe('activityReportScope', () => {
  it('includes open issues linked to its equipment, under that equipment', () => {
    const { scopedIssues, directIds } = activityReportScope({
      activity: { id: 'a', issues: ['1'] },
      equipment: [{ _id: 'e1', tag: 'B-1' }],
      allIssues: [
        { id: '1', status: 'Closed' },
        { id: '2', status: 'Open', assetId: 'e1' },
        { id: '3', status: 'Closed', assetId: 'e1' },
        { id: '4', status: 'Open', equipmentIds: ['e1'] },
        { id: '5', status: 'Open', assetId: 'other' },
      ],
      azurePhotos: [],
    })
    expect(scopedIssues.map((i) => [i.id, i.tag])).toEqual([['1', undefined], ['2', 'B-1'], ['4', 'B-1']])
    expect([...directIds]).toEqual(['1'])
    expect(scopedIssues[1].origin).toBe('equipment')
  })
})

describe('activity report dates', () => {
  it('prints the day of the visit, not the day before', () => {
    const model = assembleActivityReportModel({
      activity: { id: 'a', name: 'Visit', startDate: '2026-11-05T00:00:00.000Z' },
      project: { name: 'P' }, equipment: [], issues: [], directIssueIds: new Set(), actions: [], actionItems: [], photos: [],
    } as any)
    expect(model.runningTitle).toContain('11/5/2026')
  })
})

describe('issueSource', () => {
  it('names a structured source and falls back to the tag', () => {
    expect(issueSource({ source: { sourceType: 'checklist', checklistTitle: 'Installation' } }, 'B-1')).toBe('Installation')
    expect(issueSource({ source: { sourceType: '' }, origin: '' }, 'B-1')).toBe('B-1')
    expect(issueSource({ source: 'Site walk' })).toBe('Site walk')
  })
})
