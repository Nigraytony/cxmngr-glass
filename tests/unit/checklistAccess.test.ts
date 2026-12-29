import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import http from '../../src/utils/http'
import { useUiStore } from '../../src/stores/ui'
import { canAnswerChecklist, canChangePhoto, checklistAccess, photoAccess, sharedPhotoAccess } from '../../src/utils/checklistAccess'
import ChecklistPanel from '../../src/components/ChecklistPanel.vue'

vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({}) }))

const user = { _id: 'u1', email: 'm@example.com', role: 'user' }
const access = (role: string, permissions: string[] = [], who: any = user) =>
  checklistAccess({ team: [{ _id: 'u1', email: 'm@example.com', role, permissions }] }, who, 'equipment.checklists.update')
const can = (a: ReturnType<typeof access>, responsible: string) => canAnswerChecklist(a, { responsible })

describe('who may answer a checklist', () => {
  it('matches the API', () => {
    const mech = access('Mechanical Contractor')
    expect([mech.canEdit, can(mech, 'mechanical contractor'), can(mech, 'Electrical Contractor'), can(mech, '')]).toEqual([false, true, false, false])
    const editor = access('TAB Contractor', ['equipment.checklists.update'])
    expect([editor.canEdit, can(editor, ''), can(editor, 'Engineer')]).toEqual([true, true, false])
    for (const a of [access('CxA'), access('admin'), access('Client', [], { ...user, role: 'globaladmin' })]) {
      expect([a.canEdit, can(a, 'Engineer')]).toEqual([true, true])
    }
    const stranger = checklistAccess({ team: [] }, user, 'x')
    expect([stranger.canEdit, can(stranger, 'Engineer'), can(stranger, '')]).toEqual([false, false, false])
  })
})

describe('who may add photos', () => {
  it('matches the API', () => {
    const photos = (role: string, permissions: string[] = [], who: any = user) =>
      photoAccess({ team: [{ _id: 'u1', role, permissions }] }, who, 'systems', [{ responsible: 'Mechanical Contractor' }])
    const mech = photos('mechanical contractor')
    expect(mech).toEqual({ canAdd: true, canManage: false })
    expect([canChangePhoto(mech, user, 'u1'), canChangePhoto(mech, user, 'u2'), canChangePhoto(mech, user, undefined)]).toEqual([true, false, false])
    expect(photos('Electrical Contractor', ['equipment.update', 'systems.read'])).toEqual({ canAdd: false, canManage: false })
    expect(photos('Engineer', ['systems.checklists.update'])).toEqual({ canAdd: true, canManage: false })
    for (const a of [photos('CxA'), photos('Engineer', ['systems.update'])]) {
      expect(a).toEqual({ canAdd: true, canManage: true })
      expect(canChangePhoto(a, user, 'u2')).toBe(true)
    }
  })

  it('on issues and activities is everyone on the team', () => {
    const shared = (team: any[], kind: 'issues' | 'activities' = 'issues') => sharedPhotoAccess({ team }, user, kind)
    expect(shared([{ _id: 'u1', role: 'Client', permissions: ['activities.update'] }])).toEqual({ canAdd: true, canManage: false })
    expect(shared([{ _id: 'u1', role: 'Client', permissions: ['activities.update'] }], 'activities')).toEqual({ canAdd: true, canManage: true })
    expect(shared([{ _id: 'u1', role: 'CxA' }])).toEqual({ canAdd: true, canManage: true })
    expect(shared([{ _id: 'u2', role: 'CxA' }])).toEqual({ canAdd: false, canManage: false })
  })
})

describe('the checklist screen', () => {
  const section = (number: number, responsible: string, system: string) => ({ number, title: `S${number}`, system, responsible, questions: [{ number: 1, question_text: 'Q', answer: null }] })
  const show = (a?: any) => mount(ChecklistPanel, {
    props: { modelValue: [section(1, 'Electrical Contractor', 'Power'), section(2, 'Mechanical Contractor', 'HVAC')], access: a } as any,
    global: { stubs: { Modal: true, IssueForm: true, OprItemPicker: true, OprLinkVerification: true, RouterLink: true } },
  })
  beforeEach(() => { sessionStorage.clear(); setActivePinia(createPinia()) })

  it('opens only the assigned checklist to a contractor', async () => {
    const w = show(access('Mechanical Contractor'))
    const yes = w.findAll('button[title="Yes"]')
    expect(yes.map((b) => b.attributes('disabled') !== undefined)).toEqual([true, false])
    for (const title of ['New checklist', 'Edit', 'Delete']) expect(w.find(`button[title="${title}"]`).exists()).toBe(false)
    await yes[1].trigger('click')
    const saved = w.emitted('update:modelValue')!.at(-1)![0] as any[]
    expect(saved.map((s) => s.questions[0].answer)).toEqual([null, 'yes'])
  })

  it('answers the checklist shown when the list is filtered', async () => {
    const w = show()
    expect(w.find('button[title="Delete"]').exists()).toBe(true)
    await w.findAll('select')[1].setValue('HVAC')
    await w.get('button[title="Yes"]').trigger('click')
    const saved = w.emitted('update:modelValue')!.at(-1)![0] as any[]
    expect(saved.map((s) => s.questions[0].answer)).toEqual([null, 'yes'])
  })
})

describe('the payment message', () => {
  const refuse = (code?: string) => http.get('/x', {
    adapter: (config: any) => Promise.reject(Object.assign(new Error('402'), { config, response: { status: 402, data: { code } } })),
  } as any).catch(() => {})

  it('is not shown for a project without the OPR add-on', async () => {
    setActivePinia(createPinia())
    const warn = vi.spyOn(useUiStore(), 'showWarning').mockImplementation(() => {})
    await refuse('OPR_ADDON_REQUIRED')
    expect(warn).not.toHaveBeenCalled()
    await refuse()
    expect(warn).toHaveBeenCalledOnce()
  })
})
