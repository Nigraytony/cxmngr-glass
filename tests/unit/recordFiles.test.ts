// Photo and attachment panels show only their own record's files, also while
// offline, where nothing replaces what an earlier panel loaded.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }))
vi.mock('../../src/utils/http', () => ({ default: http, http }))
vi.mock('../../src/data/offlineServiceWorker', () => ({ registerOfflineServiceWorker: vi.fn(), unregisterOfflineServiceWorker: vi.fn() }))
vi.mock('../../src/utils/documentAccess', () => ({
  useDocumentAccess: () => ({ canAdd: { value: true }, canChange: { value: true }, canDelete: { value: true } }),
}))

import { db } from '../../src/data/db'
import { setCheckedOutProject, setOnline } from '../../src/data/offlineGate'
import { useOfflineStore } from '../../src/stores/offline'
import AzurePhotosPanel from '../../src/components/photos/AzurePhotosPanel.vue'
import AzureAttachmentsPanel from '../../src/components/attachments/AzureAttachmentsPanel.vue'

const folder = (id: string, name: string, parentId: string | null, children: any[] = []) => ({ id, name, parentId, children })
const root = {
  children: ['Photos', 'Attachments'].map((kind) => folder(kind, kind, null, [
    folder(`${kind}-Issue`, 'Issue', kind, ['a', 'b'].map((r) => folder(`${kind}-${r}`, r, `${kind}-Issue`))),
  ])),
}
const fileIn = (folderId: string) => ({ id: `f-${folderId}`, originalName: `${folderId}.jpg`, contentType: 'image/jpeg', sizeBytes: 1, status: 'ready', createdAt: '2027-01-01' })
let slow: Record<string, Promise<void>> = {}

beforeEach(async () => {
  setActivePinia(createPinia())
  setCheckedOutProject(null)
  setOnline(true)
  slow = {}
  await db.photos.clear()
  http.get.mockReset()
  http.get.mockImplementation(async (url: string, opts: any) => {
    if (url.endsWith('/folders/tree')) return { data: { root } }
    if (url.endsWith('/docs/files')) {
      await slow[opts.params.folderId]
      return { data: { files: [fileIn(opts.params.folderId)] } }
    }
    return { data: { previewUrl: 'https://storage/x' } }
  })
})
const show = (panel: any, entityId: string) => mount(panel, { props: { projectId: 'p1', entityType: 'Issue', entityId }, global: { stubs: { Modal: true } } })
const settle = async () => { await flushPromises(); await new Promise((r) => setTimeout(r, 20)); await flushPromises() }

describe('files of a record', () => {
  it('are not shown on another record opened offline', async () => {
    const first = show(AzurePhotosPanel, 'a')
    await settle()
    expect(first.emitted('update:count')?.at(-1)).toEqual([1])
    setCheckedOutProject('p1')
    setOnline(false)
    const second = show(AzurePhotosPanel, 'new-issue')
    await settle()
    expect(second.emitted('update:count')?.at(-1)).toEqual([0])
    expect(second.findAll('img')).toHaveLength(0)
  })

  it('stay apart when photos and attachments are shown together', async () => {
    const photos = show(AzurePhotosPanel, 'a')
    const files = show(AzureAttachmentsPanel, 'a')
    await settle()
    expect(photos.html()).toContain('Photos-a.jpg')
    expect(photos.html()).not.toContain('Attachments-a.jpg')
    expect(files.text()).toContain('Attachments-a.jpg')
    expect(files.text()).not.toContain('Photos-a.jpg')
  })

  it('do not appear when they arrive after moving on to the next record', async () => {
    let arrive = () => {}
    slow['Photos-a'] = new Promise((r) => { arrive = r })
    const panel = show(AzurePhotosPanel, 'a')
    await settle()
    await panel.setProps({ entityId: 'b' })
    await settle()
    arrive()
    await settle()
    expect(panel.html()).toContain('Photos-b.jpg')
    expect(panel.html()).not.toContain('Photos-a.jpg')
  })

  it('offline, attachments say they need a connection instead of failing', async () => {
    setCheckedOutProject('p1')
    setOnline(false)
    const offline = useOfflineStore()
    offline.checkedOutProjectId = 'p1'
    offline.isOnline = false
    const files = show(AzureAttachmentsPanel, 'a')
    await settle()
    expect(http.get).not.toHaveBeenCalled()
    expect(files.text()).toContain('You are offline')
  })
})
