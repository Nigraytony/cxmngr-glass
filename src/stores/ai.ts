import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import http from '../utils/http'
import { useAuthStore } from './auth'

export type AiRole = 'user' | 'assistant'

export const ASSISTANT_MOODS = [
  'neutral',
  'thinking',
  'working',
  'happy',
  'surprised',
  'sad',
  'celebrating',
] as const
export type AssistantMood = typeof ASSISTANT_MOODS[number]

function coerceMood(v: any): AssistantMood {
  const s = typeof v === 'string' ? v.toLowerCase() : ''
  return (ASSISTANT_MOODS as readonly string[]).includes(s) ? (s as AssistantMood) : 'neutral'
}

export interface AiMessage {
  role: AiRole
  content: string
  ts: string
  mood?: AssistantMood
}

export interface SuggestedTag {
  tag: string
  confidence?: number
  reason?: string
}

export const useAiStore = defineStore('ai', () => {
  const open = ref(false)
  const messages = ref<AiMessage[]>([])
  const sending = ref(false)
  const draft = ref('')
  const loadedProjectId = ref<string>('')
  const historyLoaded = ref(false)

  function toggleOpen(val?: boolean) {
    open.value = typeof val === 'boolean' ? val : !open.value
  }

  function clear() {
    messages.value = []
    draft.value = ''
  }

  // Chats are private: never show one to the next person who signs in here.
  const auth = useAuthStore()
  watch(() => auth.user?._id || auth.user?.id, () => {
    clear()
    historyLoaded.value = false
  }, { flush: 'sync' })

  async function loadHistory(projectId: string, opts?: { limit?: number }) {
    const pid = String(projectId || '').trim()
    if (!pid) throw new Error('projectId is required')
    if (loadedProjectId.value !== pid) {
      messages.value = []
      historyLoaded.value = false
      loadedProjectId.value = pid
    }
    if (historyLoaded.value) return
    const limit = typeof opts?.limit === 'number' ? Math.max(1, Math.min(200, Math.floor(opts.limit))) : 50
    const { data } = await http.get('/api/assistant/chat', { params: { projectId: pid, limit } })
    const rows = Array.isArray(data?.messages) ? data.messages : []
    messages.value = rows.map((m: any) => ({
      role: (m?.role === 'assistant' ? 'assistant' : 'user') as AiRole,
      content: String(m?.content || ''),
      ts: String(m?.ts || new Date().toISOString()),
    }))
    historyLoaded.value = true
  }

  async function persistMessage(projectId: string, role: AiRole, content: string) {
    const pid = String(projectId || '').trim()
    if (!pid) throw new Error('projectId is required')
    const body = { role, content: String(content || '').trim() }
    if (!body.content) return
    await http.post('/api/assistant/chat', body, { params: { projectId: pid } })
  }

  async function send(projectId: string, context?: any) {
    const text = String(draft.value || '').trim()
    if (!text) return
    const pid = String(projectId || '').trim()
    if (!pid) throw new Error('projectId is required')

    if (loadedProjectId.value !== pid || !historyLoaded.value) {
      await loadHistory(pid).catch(() => {
        loadedProjectId.value = pid
        historyLoaded.value = true
      })
    }

    const userMsg: AiMessage = { role: 'user', content: text, ts: new Date().toISOString() }
    messages.value.push(userMsg)
    draft.value = ''

    sending.value = true
    try {
      const payload = {
        projectId: pid,
        messages: messages.value.map(m => ({ role: m.role, content: m.content })),
        context: context || null,
      }
      const { data } = await http.post('/api/ai/chat', payload)
      const reply = String(data?.message || '').trim()
      const assistantMsg: AiMessage = {
        role: 'assistant',
        content: reply || '(no response)',
        ts: new Date().toISOString(),
        mood: coerceMood(data?.mood),
      }
      messages.value.push(assistantMsg)

      try {
        await persistMessage(pid, 'user', userMsg.content)
        await persistMessage(pid, 'assistant', assistantMsg.content)
      } catch (_) {
        // Ignore persistence errors; chat should still work.
      }
    } finally {
      sending.value = false
    }
  }

  async function suggestTags(projectId: string, entityType: string, entity: any, opts?: { existingTags?: string[], allowedTags?: string[] }) {
    const pid = String(projectId || '').trim()
    if (!pid) throw new Error('projectId is required')
    const et = String(entityType || '').trim()
    if (!et) throw new Error('entityType is required')
    const payload = {
      projectId: pid,
      entityType: et,
      entity: entity || {},
      existingTags: Array.isArray(opts?.existingTags) ? opts?.existingTags : undefined,
      allowedTags: Array.isArray(opts?.allowedTags) ? opts?.allowedTags : undefined,
    }
    const { data } = await http.post('/api/ai/suggest-tags', payload)
    const tags = Array.isArray(data?.tags) ? data.tags : []
    return tags as SuggestedTag[]
  }

  return { open, messages, sending, draft, toggleOpen, clear, loadHistory, send, suggestTags }
})
