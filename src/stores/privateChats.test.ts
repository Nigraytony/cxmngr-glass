import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('../utils/http', () => ({ default: http }))

import { useAuthStore } from './auth'
import { useAgentStore } from './agent'
import { useAiStore } from './ai'

describe('chats when someone else signs in on the same screen', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    http.get.mockReset()
    http.get.mockResolvedValue({ data: { run: null, messages: [{ _id: '1', role: 'user', content: 'private' }] } })
  })

  it.each([['Agent', useAgentStore], ['assistant', useAiStore]])('empties the %s chat and loads the new person\'s', async (_name, useStore) => {
    const auth = useAuthStore()
    auth.user = { _id: 'a' } as any
    const chat = useStore()
    await chat.loadHistory('p')
    expect(chat.messages).toHaveLength(1)
    auth.user = null
    expect(chat.messages).toHaveLength(0)
    auth.user = { _id: 'b' } as any
    await chat.loadHistory('p')
    expect(http.get).toHaveBeenCalledTimes(2)
  })
})
