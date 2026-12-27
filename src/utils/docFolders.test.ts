import { describe, expect, it } from 'vitest'
import { folderChoices } from './docFolders'

describe('folderChoices', () => {
  it('lists every folder, by its readable path', () => {
    const tree = { root: { id: null, name: '/', children: [
      { id: '2', name: 'Cx Plan', path: 'Cx Plan', labelPath: 'Cx Plan', children: [] },
      { id: '1', name: 'Attachments', path: 'Attachments', children: [
        { id: '3', name: '6a1a116efdbf6aba6c726818', path: 'Attachments/6a1a116efdbf6aba6c726818', labelPath: 'Attachments/B-1 – Boiler' },
      ] },
    ] } }
    expect(folderChoices(tree)).toEqual([
      { id: '1', path: 'Attachments' },
      { id: '3', path: 'Attachments/B-1 – Boiler' },
      { id: '2', path: 'Cx Plan' },
    ])
    expect(folderChoices(null)).toEqual([])
  })
})
