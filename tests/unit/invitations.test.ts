import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('../../src/utils/http', () => ({ default: http }))
vi.mock('../../src/stores/auth', () => ({ useAuthStore: () => ({ fetchMe: vi.fn() }) }))

import { useInvitationsStore } from '../../src/stores/invitations'
import { inviteToken, rememberInviteToken } from '../../src/utils/inviteLink'

const TOKEN = 'a1'.repeat(20)

describe('accepting an invitation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    sessionStorage.clear()
    vi.clearAllMocks()
  })

  it('sends the token from the emailed link, once', async () => {
    rememberInviteToken(TOKEN)
    http.post.mockResolvedValue({ data: { projectId: 'p' } })
    const store = useInvitationsStore()
    expect(await store.acceptInvite('i')).toBe('p')
    expect(http.post).toHaveBeenCalledWith('/api/projects/invitations/i/accept', { token: TOKEN })
    expect(inviteToken()).toBe('')
  })

  it('treats "we emailed you a link" as a notice, and other refusals as errors', async () => {
    const store = useInvitationsStore()
    http.post.mockRejectedValueOnce({ response: { status: 403, data: { error: 'Open the link', code: 'EMAIL_CONFIRMATION_SENT' } } })
    expect(await store.acceptInvite('i')).toBe(false)
    expect(store.notice).toBe('Open the link')
    http.post.mockRejectedValueOnce({ response: { status: 402, data: { error: 'Payment required' } } })
    await store.acceptInvite('i')
    expect(store.notice).toBe(null)
    expect(store.error).toBe('Payment required')
  })

  it('ignores a malformed token', () => {
    rememberInviteToken('<script>')
    expect(inviteToken()).toBe('')
  })
})
