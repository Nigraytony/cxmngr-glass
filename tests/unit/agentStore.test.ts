import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'

vi.mock('../../src/utils/http', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
import http from '../../src/utils/http'
import { useAgentStore } from '../../src/stores/agent'
import AgentPlan from '../../src/components/agent/AgentPlan.vue'

const get = http.get as any
const post = http.post as any
const run = (extra = {}) => ({ id: 'r1', status: 'running', stopRequested: false, statusText: 'Thinking…', plan: [], steps: [], message: '', replyId: 'm1', rev: 1, ...extra })
const fail = (status: number, data = {}) => Promise.reject({ message: 'x', response: { status, data } })

describe('agent store', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.useFakeTimers(); get.mockReset(); post.mockReset() })
  afterEach(() => { vi.useRealTimers() })

  it('picks up a running job on load and shows its reply when it ends', async () => {
    const s = useAgentStore()
    get.mockResolvedValueOnce({ data: { messages: [{ _id: 'u1', role: 'user', content: 'go' }], run: run() } })
    await s.loadHistory('p1')
    expect(s.sending).toBe(true)
    expect(s.messages[1]).toMatchObject({ id: 'm1', pending: true })
    get.mockResolvedValueOnce({ data: { unchanged: true } })
      .mockResolvedValueOnce({ data: { run: run({ rev: 2, status: 'done', message: 'Done.' }) } })
    await vi.advanceTimersByTimeAsync(3100)
    expect(s.messages).toHaveLength(2)
    expect(s.messages[1]).toMatchObject({ content: 'Done.', pending: false })
    expect(s.sending).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('keeps trying through a lost connection', async () => {
    const s = useAgentStore()
    post.mockResolvedValueOnce({ data: { run: run() } })
    expect(await s.send('p1', 'go')).toBe(true)
    get.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({ data: { unchanged: true } })
    await vi.advanceTimersByTimeAsync(1600)
    expect(s.messages[1].status).toMatch(/Reconnecting/)
    get.mockResolvedValue({ data: { unchanged: true } })
    await vi.advanceTimersByTimeAsync(3100)
    expect(s.messages[1].status).toBe('Thinking…')
    s.clear()
  })

  it('gives the message back when it could not start, and shows a teammate\'s job', async () => {
    const s = useAgentStore()
    post.mockReturnValueOnce(fail(503, { error: 'Restarting' }))
    expect(await s.send('p1', 'go')).toBe(false)
    expect(s.messages).toEqual([])
    expect(s.error).toBe('Restarting')

    post.mockReturnValueOnce(fail(409, { error: 'Busy', code: 'AGENT_BUSY' }))
    get.mockResolvedValueOnce({ data: { messages: [], run: run() } })
    expect(await s.send('p1', 'go')).toBe(false)
    expect(s.running).toBe(true)
    expect(s.error).toBe('Busy')
    s.clear()
  })

  it('stops once, and says so if that fails', async () => {
    const s = useAgentStore()
    post.mockResolvedValueOnce({ data: { run: run() } })
    await s.send('p1', 'go')
    post.mockReturnValueOnce(fail(500, { error: 'No' }))
    const p = s.stop('p1')
    expect(s.stopping).toBe(true)
    await p
    expect(s.stopping).toBe(false)
    expect(s.error).toMatch(/Could not stop/)
    s.clear()
  })

  it('stops polling when the chat is left', async () => {
    const s = useAgentStore()
    post.mockResolvedValueOnce({ data: { run: run() } })
    await s.send('p1', 'go')
    s.clear()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(get).not.toHaveBeenCalled()
  })
})

it('AgentPlan says each step\'s state in words', () => {
  const w = mount(AgentPlan, { props: { steps: [{ title: 'A', status: 'done' }, { title: 'B', status: 'in_progress' }], running: true } })
  expect(w.text()).toContain('A (done)')
  expect(w.text()).toContain('B (in progress)')
})
