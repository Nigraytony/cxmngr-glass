import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import http from '../utils/http'
import { useAuthStore } from './auth'
import type { AgentStep } from '../utils/agentSummary'

export interface PlanStep {
  title: string
  status: 'pending' | 'in_progress' | 'done'
}

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  toolResults?: AgentStep[]
  plan?: PlanStep[]
  createdAt: Date
  pending?: boolean
  // What the Agent is doing right now (e.g. "Creating template…").
  status?: string
}

// A job on the server. It keeps going whether or not anyone is watching.
interface AgentRun {
  id: string
  status: 'running' | 'done' | 'stopped' | 'failed'
  stopRequested: boolean
  statusText: string
  plan: PlanStep[]
  steps: AgentStep[]
  message: string
  replyId: string
  rev: number
}

// How much of the chat the page loads, and how much the server keeps.
const HISTORY_LIMIT = 50
const KEPT_MESSAGES = 300

const POLL_MS = 1500
const MAX_RETRY_MS = 15_000

function wait(ms: number) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function errorText(e: any) {
  return String(e?.response?.data?.error || (e?.response ? e.message : 'Could not reach the server.') || 'Request failed')
}

export const useAgentStore = defineStore('agent', () => {
  const messages = ref<AgentMessage[]>([])
  const starting = ref(false)
  const run = ref<AgentRun | null>(null)
  const loadingHistory = ref(false)
  const error = ref('')
  const loadedProjectId = ref('')

  const running = computed(() => run.value?.status === 'running')
  const stopping = computed(() => running.value && Boolean(run.value?.stopRequested))
  const sending = computed(() => starting.value || running.value)

  // Goes up whenever the chat shown changes; older requests then give up.
  let view = 0

  function generateId() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }

  function readMessages(data: any): AgentMessage[] {
    const raw = Array.isArray(data?.messages) ? data.messages : []
    return raw.map((m: Record<string, unknown>) => ({
      id: String(m._id || generateId()),
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: String(m.content || ''),
      toolResults: Array.isArray(m.toolResults) ? (m.toolResults as AgentStep[]) : [],
      plan: Array.isArray(m.plan) ? (m.plan as PlanStep[]) : [],
      createdAt: m.createdAt ? new Date(m.createdAt as string) : new Date(),
    }))
  }

  function patchMessage(id: string, patch: Partial<AgentMessage>) {
    messages.value = messages.value.map((m) => (m.id === id ? { ...m, ...patch } : m))
  }

  /** Show a run as the Agent's message: progress while it runs, then the reply. */
  function showRun(r: AgentRun) {
    run.value = r
    const active = r.status === 'running'
    const shown: AgentMessage = {
      id: r.replyId,
      role: 'assistant',
      content: r.message,
      toolResults: r.steps,
      plan: r.plan,
      createdAt: new Date(),
      pending: active,
      status: r.stopRequested && active ? 'Stopping after the current step…' : r.statusText,
    }
    if (messages.value.some((m) => m.id === r.replyId)) patchMessage(r.replyId, shown)
    else messages.value = [...messages.value, shown]
  }

  async function follow(projectId: string, first: AgentRun) {
    const mine = view
    let rev = first.rev
    let failures = 0
    showRun(first)
    while (mine === view && run.value?.status === 'running') {
      await wait(failures ? Math.min(POLL_MS * 2 ** failures, MAX_RETRY_MS) : POLL_MS)
      if (mine !== view) return
      try {
        const { data } = await http.get(`/api/agent/runs/${first.id}`, { params: { projectId, rev } })
        if (mine !== view) return
        if (data?.run) {
          rev = data.run.rev
          showRun(data.run)
        } else if (failures) {
          showRun(run.value!)
        }
        failures = 0
      } catch (e: any) {
        if (mine !== view) return
        const status = e?.response?.status
        if (status === 403 || status === 404) {
          run.value = null
          patchMessage(first.replyId, { pending: false, status: '', content: errorText(e) })
          return
        }
        failures += 1
        patchMessage(first.replyId, { status: 'Connection lost. Reconnecting…' })
      }
    }
  }

  /** Load the conversation and pick up a job that is still running. */
  async function loadHistory(projectId: string) {
    if (!projectId || loadedProjectId.value === projectId) return
    const mine = ++view
    run.value = null
    loadingHistory.value = true
    error.value = ''
    try {
      const { data } = await http.get('/api/agent/history', { params: { projectId, limit: HISTORY_LIMIT } })
      if (mine !== view) return
      messages.value = readMessages(data)
      if (data?.run) void follow(projectId, data.run)
    } catch (e) {
      if (mine !== view) return
      messages.value = []
      error.value = `Could not load the conversation. ${errorText(e)}`
    } finally {
      if (mine === view) {
        loadedProjectId.value = projectId
        loadingHistory.value = false
      }
    }
  }

  /** The whole conversation, for a copy or a PDF; the page may show only its latest part. */
  async function wholeChat(projectId: string): Promise<AgentMessage[]> {
    if (messages.value.length < HISTORY_LIMIT) return messages.value
    const { data } = await http.get('/api/agent/history', { params: { projectId, limit: KEPT_MESSAGES } })
    return readMessages(data)
  }

  /** Start a job. False when it could not be started, so the draft can be kept. */
  async function send(projectId: string, content: string, files: File[] = []): Promise<boolean> {
    const text = content.trim()
    if (!projectId || sending.value || (!text && !files.length)) return false
    const mine = view
    error.value = ''

    const marker = files.length ? ` (📎 ${files.length} file${files.length === 1 ? '' : 's'} attached)` : ''
    const userId = generateId()
    const pendingId = generateId()
    messages.value = [
      ...messages.value,
      { id: userId, role: 'user', content: (text || 'Please analyse the attached file(s).') + marker, createdAt: new Date() },
      { id: pendingId, role: 'assistant', content: '', createdAt: new Date(), pending: true, status: files.length ? 'Uploading…' : '' },
    ]

    let body: FormData | { projectId: string; message: string } = { projectId, message: text }
    if (files.length) {
      body = new FormData()
      body.append('projectId', projectId)
      body.append('message', text)
      for (const f of files) body.append('files', f)
    }

    starting.value = true
    try {
      const { data } = await http.post('/api/agent/chat', body)
      if (mine !== view) return true
      if (!data?.run) throw new Error('unexpected response')
      messages.value = messages.value.filter((m) => m.id !== pendingId)
      void follow(projectId, data.run)
      return true
    } catch (e: any) {
      if (mine !== view) return true
      messages.value = messages.value.filter((m) => m.id !== pendingId && m.id !== userId)
      // Perhaps this person started a job in another window: show it.
      if (e?.response?.data?.code === 'AGENT_BUSY') {
        loadedProjectId.value = ''
        await loadHistory(projectId)
      }
      error.value = errorText(e)
      return false
    } finally {
      starting.value = false
    }
  }

  async function stop(projectId: string) {
    const r = run.value
    if (!r || r.status !== 'running' || r.stopRequested) return
    error.value = ''
    showRun({ ...r, stopRequested: true })
    try {
      await http.post(`/api/agent/runs/${r.id}/stop`, { projectId })
    } catch (e) {
      if (run.value?.id !== r.id || run.value.status !== 'running') return
      showRun({ ...run.value, stopRequested: false })
      error.value = `Could not stop the Agent. ${errorText(e)}`
    }
  }

  /** Empty the chat on screen. A running job is not affected. */
  function clear() {
    view += 1
    messages.value = []
    run.value = null
    loadedProjectId.value = ''
    loadingHistory.value = false
    error.value = ''
  }

  /** Delete this person's conversation for good. */
  async function deleteHistory(projectId: string): Promise<boolean> {
    error.value = ''
    try {
      await http.delete('/api/agent/history', { params: { projectId } })
      clear()
      loadedProjectId.value = projectId
      return true
    } catch (e) {
      error.value = `Could not delete the conversation. ${errorText(e)}`
      return false
    }
  }

  // Chats are private: never show one to the next person who signs in here.
  const auth = useAuthStore()
  watch(() => auth.user?._id || auth.user?.id, clear, { flush: 'sync' })

  return { messages, sending, running, stopping, loadingHistory, error, loadedProjectId, loadHistory, wholeChat, send, stop, clear, deleteHistory }
})
