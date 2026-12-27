import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const apiMock = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), defaults: { headers: { common: {} as any } },
  interceptors: { response: { use: vi.fn() }, request: { use: vi.fn() } },
}))
vi.mock('../../src/utils/api', () => ({ api: apiMock, default: apiMock, getApiBase: () => '', apiUrl: (p: string) => p }))

import { db } from '../../src/data/db'
import { setCheckedOutProject, setOnline } from '../../src/data/offlineGate'
import { useAuthStore } from '../../src/stores/auth'
import { useProjectStore } from '../../src/stores/project'

const DAY = 86_400_000
const user = { _id: 'u1', firstName: 'Field' }
const checkout = (over = {}) => db.meta.put({ key: 'checkout', projectId: 'p1', checkedOutAt: 1, grantExpiresAt: Date.now() + DAY, user, ...over })
const noNetwork = () => Object.assign(new Error('Network Error'), { request: {} })
const refused = () => Object.assign(new Error('401'), { response: { status: 401, data: {} } })
const failWith = (e: () => any) => { apiMock.get.mockImplementation(async () => { throw e() }); apiMock.post.mockImplementation(async () => { throw e() }) }

describe('opening the app without a network', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear(); sessionStorage.clear()
    localStorage.setItem('offline.enabled', '1')
    setCheckedOutProject(null); setOnline(true)
    await Promise.all(db.tables.map((t) => t.clear()))
    failWith(noNetwork)
  })
  const open = async () => { const auth = useAuthStore(); await auth.bootstrap(); return auth }

  it('continues as the user on the checked-out project', async () => {
    await checkout()
    await db.projects.put({ _id: 'p1', name: 'Hall' })
    const auth = await open()
    expect(auth.isAuthenticated).toBe(true)
    expect(auth.accessToken).toBeNull()
    await vi.waitFor(() => expect(useProjectStore().currentProject?.name).toBe('Hall'))
  })

  it.each([
    ['nothing is checked out', async () => {}, noNetwork],
    ['the checkout has expired', () => checkout({ grantExpiresAt: Date.now() - 1 }), noNetwork],
    ['the server answered and refused', () => checkout(), refused],
    ['offline mode is off', async () => { await checkout(); localStorage.removeItem('offline.enabled') }, noNetwork],
  ])('asks to sign in when %s', async (_name, prepare, error) => {
    await prepare()
    failWith(error)
    expect((await open()).isAuthenticated).toBe(false)
  })

  it('does not reopen after signing out', async () => {
    await checkout()
    await (await open()).logout()
    setActivePinia(createPinia())
    expect((await open()).isAuthenticated).toBe(false)
    expect((await db.meta.get('checkout'))?.projectId).toBe('p1') // queued work is kept
  })
})
