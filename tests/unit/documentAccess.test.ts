import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../src/data/offlineServiceWorker', () => ({ registerOfflineServiceWorker: vi.fn(), unregisterOfflineServiceWorker: vi.fn() }))

import AzureAttachmentsPanel from '../../src/components/attachments/AzureAttachmentsPanel.vue'
import AzurePhotosPanel from '../../src/components/photos/AzurePhotosPanel.vue'
import { useAuthStore } from '../../src/stores/auth'
import { useDocumentsStore } from '../../src/stores/documents'
import { useProjectStore } from '../../src/stores/project'

const file = { id: 'f1', originalName: 'a.png', contentType: 'image/png', sizeBytes: 5, status: 'ready' }

async function open(panel: any, role: string, hasFolder: boolean, extra: any = {}) {
  useAuthStore().$patch({ user: { _id: 'u1', email: 'm@example.com' } } as any)
  const project = { id: 'p1', _id: 'p1', team: [{ _id: 'u1', role, permissions: ['issues.read'] }] }
  useProjectStore().$patch({ currentProjectId: 'p1', projects: [project], currentProject: project } as any)
  const docs = useDocumentsStore()
  const node = (id: string, name: string, parentId: string | null, children: any[] = []) => ({ id, name, parentId, children })
  const tree = ['Photos', 'Attachments'].map((k) => node(k, k, null, [node(`${k}2`, 'Issue', k, [node(`${k}3`, 'i1', `${k}2`)])]))
  docs.fetchFoldersTree = vi.fn(async () => { docs.foldersRoot = node('', '/', null, hasFolder ? tree : []) as any })
  docs.createFolder = vi.fn(async () => ({ id: 'new' })) as any
  docs.listFiles = vi.fn(async (_p: string, id: string) => (id ? [file] : [])) as any
  docs.getPreviewUrl = vi.fn(async () => ({ previewUrl: 'x' })) as any
  docs.files = [{ ...file, id: 'other', originalName: 'another-record.png' }] as any
  const w = mount(panel, { props: { projectId: 'p1', entityType: 'Issue', entityId: 'i1', ...extra }, global: { stubs: { Modal: true } } })
  await flushPromises()
  return { html: w.html(), docs, count: w.emitted('update:count')?.at(-1)?.[0] }
}

describe.each([['photos', AzurePhotosPanel], ['attachments', AzureAttachmentsPanel]])('the %s of a record', (_n, panel) => {
  beforeEach(() => setActivePinia(createPinia()))

  it('can be viewed but not changed by a contractor', async () => {
    const { html, count } = await open(panel, 'Mechanical Contractor', true)
    expect(count).toBe(1)
    expect(html).not.toContain('another-record')
    expect(html).toContain('a.png')
    expect(html).not.toMatch(/Upload|Delete|Rename/)
  })
  it('shows an empty list when nothing was added, without trying to add a folder', async () => {
    const { html, docs, count } = await open(panel, 'Mechanical Contractor', false)
    expect(docs.createFolder).not.toHaveBeenCalled()
    expect(count).toBe(0)
    expect(html).not.toContain('another-record')
    expect(html).toMatch(/No photos yet|No files uploaded yet/)
  })
  it('can be changed by the CxA', async () => {
    const { html } = await open(panel, 'CxA', true)
    expect(html).toMatch(/Upload/)
    expect(html).toMatch(/Delete/)
  })
})

describe('the photos of a system', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const role = 'Mechanical Contractor'

  it('can be added by whoever answers its checklists, who may remove only their own', async () => {
    for (const [createdBy, removable] of [['u1', true], ['u2', false]] as const) {
      setActivePinia(createPinia())
      Object.assign(file, { createdBy })
      const { html } = await open(AzurePhotosPanel, role, true, { access: { canAdd: true, canManage: false } })
      expect(html).toMatch(/Upload/)
      expect(html.includes('Delete photo')).toBe(removable)
    }
    setActivePinia(createPinia())
    const { html } = await open(AzurePhotosPanel, role, true, { access: { canAdd: false, canManage: false } })
    expect(html).not.toMatch(/Upload|Delete/)
  })
})
