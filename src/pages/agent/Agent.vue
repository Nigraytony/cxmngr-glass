<template>
  <div class="relative flex flex-col h-full min-h-0">
    <div
      v-if="draggingFiles && aiStatus === 'ready'"
      class="absolute inset-2 z-20 rounded-2xl border-2 border-dashed border-indigo-300/70 bg-slate-900/85 flex flex-col items-center justify-center gap-1 text-center pointer-events-none"
    >
      <p class="text-white font-medium">Drop files to attach them</p>
      <p class="text-white/60 text-xs">PDF, images, Word, Excel, CSV or text · up to {{ MAX_FILES }} files, 10 MB each</p>
    </div>

    <!-- Header -->
    <div class="shrink-0 px-6 py-4 border-b border-white/10 flex items-center gap-3">
      <img
        src="/avatars/neutral.png"
        alt=""
        class="w-10 h-10 rounded-full bg-white/10 border border-white/15 object-cover"
      >
      <div>
        <h1 class="text-white font-semibold text-lg leading-tight">Agent</h1>
        <p v-if="currentProjectName" class="text-white/50 text-xs truncate">{{ currentProjectName }}<template v-if="modelName"> · {{ modelName }}</template><template v-if="includedAi"> · {{ includedAi.usedPercent }}% of this month's included AI used</template></p>
      </div>
      <div class="ml-auto flex items-center gap-2">
        <span
          v-if="aiStatus === 'ready'"
          class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300"
        >
          Ready
        </span>
        <span
          v-else-if="aiStatus === 'loading'"
          class="text-[11px] px-2 py-0.5 rounded-full bg-white/10 border border-white/15 text-white/50"
        >
          Loading…
        </span>
        <span
          v-else-if="aiStatus === 'unavailable'"
          class="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/30 text-amber-300"
        >
          Unavailable
        </span>
        <template v-if="agent.messages.length > 0 && !agent.sending">
          <button
            type="button"
            title="Copy chat"
            aria-label="Copy chat"
            class="text-white/40 hover:text-white/70 disabled:opacity-40 transition-colors"
            :disabled="exporting"
            @click="copyChat"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" />
            </svg>
          </button>
          <button
            type="button"
            title="Download chat as PDF"
            aria-label="Download chat as PDF"
            class="text-white/40 hover:text-white/70 disabled:opacity-40 transition-colors"
            :disabled="exporting"
            @click="downloadChat"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v12M7 11l5 5 5-5M4 20h16" />
            </svg>
          </button>
        </template>
        <button
          v-if="agent.messages.length > 0 && !agent.sending"
          type="button"
          title="Delete conversation"
          aria-label="Delete conversation"
          class="text-white/40 hover:text-white/70 transition-colors"
          @click="clearConversation"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
          </svg>
        </button>
      </div>
    </div>

    <!-- No project selected -->
    <div v-if="!currentProjectId" class="flex-1 flex flex-col items-center justify-center gap-4 p-8">
      <img
        src="/avatars/neutral.png"
        alt=""
        class="w-20 h-20 rounded-full bg-white/10 border border-white/15 object-cover opacity-50"
      >
      <p class="text-white/60 text-center text-sm max-w-xs">
        Select a project from the dashboard to start using the Agent.
      </p>
    </div>

    <!-- Not available (no AI configured) -->
    <div v-else-if="aiStatus === 'unavailable'" class="flex-1 flex flex-col items-center justify-center gap-4 p-8">
      <img
        src="/avatars/neutral.png"
        alt=""
        class="w-20 h-20 rounded-full bg-white/10 border border-white/15 object-cover opacity-50"
      >
      <p class="text-white/60 text-center text-sm max-w-xs">
        {{ unavailableReason }}
      </p>
      <RouterLink
        :to="{ name: 'project-settings', params: { id: currentProjectId } }"
        class="text-xs px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-colors"
      >
        Project Settings → AI
      </RouterLink>
    </div>

    <!-- Chat area -->
    <template v-else>
      <!-- Messages -->
      <div
        ref="messagesEl"
        class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4 [color-scheme:dark]"
      >
        <!-- Empty state -->
        <div
          v-if="!agent.loadingHistory && agent.messages.length === 0"
          class="flex flex-col items-center justify-center h-full gap-6 py-12"
        >
          <img
            src="/avatars/neutral.png"
            alt=""
            class="w-24 h-24 rounded-full bg-white/10 border border-white/15 object-cover opacity-60"
          >
          <div class="text-center max-w-sm space-y-2">
            <p class="text-white/70 text-sm font-medium">What can I help you with?</p>
            <p class="text-white/40 text-xs">
              I can create, list, update, and delete tasks, activities, equipment, issues, spaces, templates, and systems.
            </p>
            <p class="text-white/40 text-xs">
              Only you can see this chat.
            </p>
          </div>
          <div class="grid grid-cols-1 gap-2 w-full max-w-sm">
            <button
              v-for="hint in examplePrompts"
              :key="hint"
              type="button"
              class="text-left text-xs px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/60 hover:text-white/80 transition-colors"
              @click="useHint(hint)"
            >
              {{ hint }}
            </button>
          </div>
        </div>

        <!-- Loading history -->
        <div v-else-if="agent.loadingHistory" class="flex items-center justify-center py-8">
          <span class="text-white/30 text-sm">Loading conversation…</span>
        </div>

        <!-- Message list -->
        <template v-else>
          <div
            v-for="msg in agent.messages"
            :key="msg.id"
            class="flex gap-3"
            :class="msg.role === 'user' ? 'justify-end' : 'justify-start'"
          >
            <!-- Agent avatar -->
            <img
              v-if="msg.role === 'assistant'"
              src="/avatars/neutral.png"
              alt=""
              class="shrink-0 w-7 h-7 rounded-full bg-white/10 border border-white/15 object-cover mt-0.5"
            >

            <div class="flex flex-col gap-2 min-w-0 max-w-[82%]">
              <!-- Bubble -->
              <div
                class="px-4 py-3 rounded-2xl text-sm leading-relaxed"
                :class="msg.role === 'user'
                  ? 'bg-indigo-600/70 text-white rounded-br-sm border border-indigo-400/20'
                  : 'bg-white/8 text-white/90 rounded-bl-sm border border-white/10'"
              >
                <!-- Typing indicator + live status narration -->
                <span v-if="msg.pending" class="flex gap-2 items-center py-0.5">
                  <span class="flex gap-1 items-center">
                    <span class="w-1.5 h-1.5 rounded-full bg-white/50 animate-bounce" style="animation-delay: 0ms" />
                    <span class="w-1.5 h-1.5 rounded-full bg-white/50 animate-bounce" style="animation-delay: 150ms" />
                    <span class="w-1.5 h-1.5 rounded-full bg-white/50 animate-bounce" style="animation-delay: 300ms" />
                  </span>
                  <span v-if="msg.status" class="text-white/50 text-xs">{{ msg.status }}</span>
                  <span v-if="msg.toolResults?.length" class="text-white/40 text-xs">· {{ msg.toolResults.length }} {{ msg.toolResults.length === 1 ? 'step' : 'steps' }} so far</span>
                </span>
                <!-- Message content -->
                <div v-else-if="msg.role === 'user'" class="whitespace-pre-wrap break-words">{{ msg.content }}</div>
                <!-- eslint-disable-next-line vue/no-v-html -- sanitised in renderAgentMarkdown -->
                <div v-else class="agent-reply" @click="onReplyClick" v-html="renderAgentMarkdown(msg.content)" />
              </div>

              <!-- Checklist: progress while it runs; afterwards only if something is left -->
              <div v-if="showPlan(msg)" class="px-4 py-3 rounded-2xl bg-white/5 border border-white/10">
                <p class="text-xs font-medium text-white/80 mb-2">{{ planHeading(msg) }}</p>
                <AgentPlan :steps="msg.plan" :running="msg.pending" />
              </div>

              <!-- What changed -->
              <AgentStepSummary v-if="msg.role === 'assistant' && !msg.pending" :steps="msg.toolResults" />
            </div>

            <!-- User avatar spacer -->
            <div
              v-if="msg.role === 'user'"
              class="shrink-0 w-7 h-7 rounded-full bg-indigo-500/30 border border-indigo-400/20 flex items-center justify-center text-xs font-medium text-white mt-0.5"
            >
              {{ userInitial }}
            </div>
          </div>
        </template>
      </div>

      <!-- Input bar -->
      <div class="shrink-0 px-4 pb-4 pt-2 border-t border-white/10">
        <!-- Attached file chips -->
        <div v-if="attachedFiles.length" class="flex flex-wrap gap-1.5 mb-2">
          <div
            v-for="(f, i) in attachedFiles"
            :key="i"
            class="flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-200"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><polyline points="14 2 14 8 20 8" />
            </svg>
            <span class="truncate max-w-[160px]">{{ f.name }}</span>
            <span class="text-indigo-300/60">{{ formatFileSize(f.size) }}</span>
            <button type="button" class="hover:text-white" @click="removeFile(i)">
              <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
        <p v-if="agent.error" role="alert" class="text-red-300 text-xs mb-2">{{ agent.error }}</p>
        <p v-if="attachError" class="text-amber-300 text-[11px] mb-2">{{ attachError }}</p>
        <form class="flex gap-2 items-end" @submit.prevent="handleSend">
          <input
            ref="fileInputEl"
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.docx,.xlsx,.xls,.csv,.txt,.md,.json,.log,.tsv,application/pdf,image/*"
            multiple
            class="hidden"
            @change="onFileChange"
          />
          <button
            type="button"
            :disabled="agent.sending || aiStatus !== 'ready' || attachedFiles.length >= MAX_FILES"
            class="shrink-0 w-10 h-10 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/70 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-colors"
            title="Attach files — PDF, images, Word, Excel, CSV, text (max 3, 10 MB each)"
            @click="fileInputEl?.click()"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
            </svg>
          </button>
          <textarea
            ref="inputEl"
            v-model="draft"
            rows="2"
            :placeholder="attachedFiles.length ? 'Tell me what to do with these files (or press Send to analyse)…' : 'Ask me anything about this project…'"
            :disabled="aiStatus !== 'ready'"
            class="flex-1 resize-none rounded-xl bg-white/5 border border-white/10 text-white placeholder-white/25
                   text-sm px-4 py-3 focus:outline-none focus:border-white/25 focus:bg-white/8 transition
                   disabled:opacity-40 disabled:cursor-not-allowed"
            style="max-height: 200px; overflow-y: auto; field-sizing: content; color-scheme: dark;"
            @keydown.enter.exact.prevent="handleSend"
            @keydown.enter.shift.exact="draft += '\n'"
            @input="autoGrow"
          />
          <button
            v-if="agent.running"
            type="button"
            :disabled="agent.stopping"
            class="shrink-0 h-10 px-3 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 disabled:opacity-60
                   disabled:cursor-not-allowed text-white text-sm flex items-center gap-2 transition-colors"
            @click="agent.stop(currentProjectId)"
          >
            <svg viewBox="0 0 16 16" fill="currentColor" class="w-3 h-3" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2" /></svg>
            {{ agent.stopping ? 'Stopping…' : 'Stop' }}
          </button>
          <button
            v-else
            type="submit"
            :disabled="(!draft.trim() && !attachedFiles.length) || agent.sending || aiStatus !== 'ready'"
            class="shrink-0 w-10 h-10 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40
                   disabled:cursor-not-allowed text-white flex items-center justify-center transition-colors"
            title="Send (Enter)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </form>
        <p v-if="agent.running" class="text-white/50 text-[11px] mt-1.5 px-1">You can leave this page. The Agent keeps working and the result will be here when you come back.</p>
        <p v-else class="text-white/25 text-[11px] mt-1.5 px-1">Enter to send · Shift+Enter for new line · Attach or drop PDFs, images, Word, Excel, CSV or text</p>
      </div>
    </template>

  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '../../stores/project'
import { useAuthStore } from '../../stores/auth'
import { useAgentStore } from '../../stores/agent'
import { useUiStore } from '../../stores/ui'
import http from '../../utils/http'
import { confirm } from '../../utils/confirm'
import { openedAsStartPage } from '../../utils/startPage'
import { renderAgentMarkdown } from '../../utils/agentMarkdown'
import { chatClipboard, chatEntries } from '../../utils/agentTranscript'
import { copyFormatted } from '../../utils/clipboard'
import AgentPlan from '../../components/agent/AgentPlan.vue'
import AgentStepSummary from '../../components/agent/AgentStepSummary.vue'

const route = useRoute()
const router = useRouter()
const projectStore = useProjectStore()
const authStore = useAuthStore()
const agent = useAgentStore()
const ui = useUiStore()

const draft = ref('')
const messagesEl = ref(null)
const inputEl = ref(null)
const fileInputEl = ref(null)
const attachedFiles = ref([])
const attachError = ref('')
const draggingFiles = ref(false)
const aiStatus = ref('loading') // 'loading' | 'ready' | 'unavailable'
const unavailableReason = ref('')
const includedAi = ref(null)
const modelName = ref('')

const MAX_FILES = 3
const MAX_FILE_BYTES = 10 * 1024 * 1024
const ACCEPTED_FILE_RE = /\.(pdf|png|jpe?g|gif|webp|docx|xlsx|xls|csv|txt|md|json|log|tsv)$/i

const currentProjectId = computed(() =>
  projectStore.currentProjectId || localStorage.getItem('selectedProjectId') || ''
)
const currentProjectName = computed(() => {
  const proj = projectStore.currentProject ||
    (projectStore.projects || []).find((p) => String(p.id || p._id) === currentProjectId.value)
  return proj ? String(proj.name || '') : ''
})
const userInitial = computed(() => {
  const name = String(authStore.user?.name || authStore.user?.email || '?')
  return name.charAt(0).toUpperCase()
})

const examplePrompts = [
  'Analyse the attached drawings and build out the project',
  'List all open issues on this project',
  'Create a task called Pre-functional walkthrough',
  'Show me all equipment in the HVAC system',
]

// ---------------------------------------------------------------------------
// AI status check
// ---------------------------------------------------------------------------

// A finished request has used some of the included AI.
watch(() => agent.sending, async (sending) => {
  const pid = currentProjectId.value
  if (sending || !includedAi.value || !pid) return
  try {
    const { data } = await http.get('/api/ai/status', { params: { projectId: pid } })
    if (pid === currentProjectId.value && data?.ai?.included?.on) includedAi.value = data.ai.included
  } catch (e) { /* the last known amount stays */ }
})

async function checkAiStatus() {
  const pid = currentProjectId.value
  if (!pid) { aiStatus.value = 'unavailable'; unavailableReason.value = 'No project selected.'; return }
  aiStatus.value = 'loading'
  modelName.value = ''
  includedAi.value = null
  try {
    const { data } = await http.get('/api/ai/status', { params: { projectId: pid } })
    if (data && data.ai && data.ai.canChat) {
      aiStatus.value = 'ready'
      modelName.value = data.ai.model || ''
      if (data.ai.included?.on) includedAi.value = data.ai.included
      unavailableReason.value = ''
    } else {
      aiStatus.value = 'unavailable'
      const reason = data && data.ai && data.ai.reason
      if (data?.ai?.message) unavailableReason.value = data.ai.message
      else if (reason === 'AI_DISABLED') unavailableReason.value = 'AI is disabled for this project. Enable it in Project Settings → AI.'
      else if (reason === 'AI_NOT_CONFIGURED' && data.ai.included?.available === 'yes') unavailableReason.value = 'Your plan includes AI. A project admin can turn it on in Project Settings → AI, or add your own key there.'
      else if (reason === 'AI_NOT_CONFIGURED') unavailableReason.value = `This project needs its own ${data.ai.providerLabel} API key. A project admin can add one in Project Settings → AI.`
      else if (reason === 'AI_NO_MODEL') unavailableReason.value = 'No AI model is selected. Choose one in Project Settings → AI.'
      else unavailableReason.value = 'AI is not available for this project.'
    }
  } catch (e) {
    aiStatus.value = 'unavailable'
    unavailableReason.value = 'Could not reach the server to check AI status.'
  }
}

// ---------------------------------------------------------------------------
// Send message
// ---------------------------------------------------------------------------

async function handleSend() {
  const text = draft.value.trim()
  const files = attachedFiles.value.slice()
  if (!text && !files.length) return
  if (agent.sending || aiStatus.value !== 'ready') return
  draft.value = ''
  attachedFiles.value = []
  attachError.value = ''
  resetInputHeight()
  const started = await agent.send(currentProjectId.value, text, files)
  if (!started) {
    // Nothing was sent, so give the message back.
    if (!draft.value) draft.value = text
    if (!attachedFiles.value.length) attachedFiles.value = files
    nextTick(autoGrow)
  }
  await scrollToBottom()
}

function openSteps(msg) {
  return (msg.plan || []).filter((s) => s.status !== 'done').length
}

function showPlan(msg) {
  return msg.role === 'assistant' && msg.plan?.length > 0 && (msg.pending || openSteps(msg) > 0)
}

function planHeading(msg) {
  const total = msg.plan.length
  return msg.pending ? `${total - openSteps(msg)} of ${total} done` : `${openSteps(msg)} of ${total} not finished`
}

function onFileChange(e) {
  const picked = Array.from(e.target.files || [])
  e.target.value = '' // allow re-selecting the same file
  addFiles(picked)
}

function addFiles(picked) {
  attachError.value = ''
  for (const f of picked) {
    if (attachedFiles.value.length >= MAX_FILES) { attachError.value = `Max ${MAX_FILES} files per message.`; break }
    if (!ACCEPTED_FILE_RE.test(f.name) && !/^image\//.test(f.type) && f.type !== 'application/pdf') {
      attachError.value = `${f.name} is not a supported type (PDF, image, Word, Excel, CSV, or text).`; continue
    }
    if (f.size > MAX_FILE_BYTES) { attachError.value = `${f.name} exceeds 10 MB.`; continue }
    attachedFiles.value.push(f)
  }
}

// Files can be dropped anywhere in the window: a near miss would otherwise make
// the browser open the file in place of the app.
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files')

function onDragOver(e) {
  if (!hasFiles(e)) return
  e.preventDefault()
  draggingFiles.value = true
}

function onDragLeave(e) {
  if (!e.relatedTarget) draggingFiles.value = false // left the window
}

function onDrop(e) {
  draggingFiles.value = false
  if (!hasFiles(e)) return
  e.preventDefault()
  if (aiStatus.value !== 'ready') return
  if (agent.sending) { attachError.value = 'Wait for the Agent to finish before attaching files.'; return }
  addFiles(Array.from(e.dataTransfer.files))
  inputEl.value?.focus()
}

const dropEvents = { dragover: onDragOver, dragleave: onDragLeave, drop: onDrop }

function removeFile(i) {
  attachedFiles.value.splice(i, 1)
  if (!attachedFiles.value.length) attachError.value = ''
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function useHint(hint) {
  draft.value = hint
  nextTick(() => inputEl.value?.focus())
}

// ---------------------------------------------------------------------------
// Scroll to bottom
// ---------------------------------------------------------------------------

async function scrollToBottom() {
  await nextTick()
  if (messagesEl.value) {
    messagesEl.value.scrollTop = messagesEl.value.scrollHeight
  }
}

// ---------------------------------------------------------------------------
// Textarea auto-grow
// ---------------------------------------------------------------------------

function autoGrow() {
  if (!inputEl.value) return
  inputEl.value.style.height = 'auto'
  inputEl.value.style.height = `${Math.min(inputEl.value.scrollHeight, 140)}px`
}

function resetInputHeight() {
  if (!inputEl.value) return
  inputEl.value.style.height = 'auto'
}

// ---------------------------------------------------------------------------
// Copy and download
// ---------------------------------------------------------------------------

const exporting = ref(false)

const personName = computed(() => {
  const u = authStore.user || {}
  return String(u.name || [u.firstName, u.lastName].filter(Boolean).join(' '))
})

async function exportChat(failed, run) {
  if (exporting.value) return
  exporting.value = true
  try {
    await run(currentProjectName.value)
  } catch (e) {
    ui.showError(e, failed)
  } finally {
    exporting.value = false
  }
}

const copyChat = () => exportChat("Couldn't copy the chat", async (projectName) => {
  await copyFormatted(agent.wholeChat(currentProjectId.value).then((m) => chatClipboard(m, { projectName, personName: personName.value })))
  ui.showSuccess('Chat copied')
})

const downloadChat = () => exportChat("Couldn't create the PDF", async (projectName) => {
  const project = projectStore.currentProject
  const messages = await agent.wholeChat(currentProjectId.value)
  const [{ generateAgentChatPdf }, { deliverPdfBytes, reportFileName }] = await Promise.all([
    import('../../reports/definitions/agentChat'),
    import('../../reports/core/deliver'),
  ])
  const bytes = await generateAgentChatPdf(chatEntries(messages, personName.value), { projectName, project })
  deliverPdfBytes(bytes, reportFileName(['agent-chat', projectName]))
})

// ---------------------------------------------------------------------------
// Clear
// ---------------------------------------------------------------------------

async function clearConversation() {
  const ok = await confirm({
    title: 'Delete this conversation?',
    message: 'Your chat with the Agent in this project will be deleted for good. Records it created or changed stay as they are.',
    confirmText: 'Delete',
    cancelText: 'Cancel',
    variant: 'danger',
  })
  if (ok && currentProjectId.value) await agent.deleteHistory(currentProjectId.value)
}

// ---------------------------------------------------------------------------
// Links inside replies: app pages open in the app, everything else in a new tab
// ---------------------------------------------------------------------------

function onReplyClick(e) {
  const a = e.target.closest?.('a[href]')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
  e.preventDefault()
  const href = a.getAttribute('href')
  if (href.startsWith('/app/')) router.push(href)
  else window.open(a.href, '_blank', 'noopener,noreferrer')
}

// ---------------------------------------------------------------------------
// Watchers
// ---------------------------------------------------------------------------

watch(currentProjectId, async (pid) => {
  if (pid) {
    agent.clear()
    await checkAiStatus()
  } else {
    aiStatus.value = 'unavailable'
  }
  // Opened as the start page, but this project has no Agent.
  if (aiStatus.value === 'unavailable' && route.name === 'agent' && openedAsStartPage()) {
    router.replace({ name: 'dashboard' })
    return
  }
  if (aiStatus.value === 'ready') {
    await agent.loadHistory(pid)
    await scrollToBottom()
  }
}, { immediate: true })

watch(() => agent.messages.length, async () => {
  await scrollToBottom()
})

// A growing checklist or the final reply: follow it, unless the user scrolled up.
watch(() => agent.messages[agent.messages.length - 1], async () => {
  const el = messagesEl.value
  if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) await scrollToBottom()
})

// Stop polling; the job itself carries on and is picked up again on return.
onBeforeUnmount(() => {
  agent.clear()
  for (const [name, fn] of Object.entries(dropEvents)) window.removeEventListener(name, fn)
})

onMounted(() => {
  for (const [name, fn] of Object.entries(dropEvents)) window.addEventListener(name, fn)
  // Handoff from the setup walkthrough: pre-fill the draft so the user can review
  // before running it (we deliberately don't auto-send).
  const handoff = String(route.query?.prompt || '').trim()
  if (handoff) draft.value = handoff
  nextTick(() => {
    inputEl.value?.focus()
    autoGrow()
  })
})
</script>

<style scoped>
.agent-reply { overflow-wrap: anywhere; }
.agent-reply :deep(> * + *) { margin-top: 0.75rem; }
.agent-reply :deep(:is(h1, h2, h3, h4, h5, h6)) { font-weight: 600; color: #fff; }
.agent-reply :deep(:is(h1, h2)) { font-size: 1rem; }
.agent-reply :deep(ul) { list-style: disc; padding-left: 1.25rem; }
.agent-reply :deep(ol) { list-style: decimal; padding-left: 1.5rem; }
.agent-reply :deep(li + li),
.agent-reply :deep(li > :is(ul, ol)) { margin-top: 0.25rem; }
.agent-reply :deep(a) { color: rgb(165 180 252); text-decoration: underline; }
.agent-reply :deep(code) { font-size: 0.75rem; background: rgb(0 0 0 / 0.3); border-radius: 0.25rem; padding: 0 0.25rem; }
.agent-reply :deep(pre) { background: rgb(0 0 0 / 0.3); border-radius: 0.25rem; padding: 0.5rem; overflow-x: auto; }
.agent-reply :deep(pre code) { background: none; padding: 0; }
.agent-reply :deep(blockquote) { border-left: 2px solid rgb(255 255 255 / 0.2); padding-left: 0.75rem; }
.agent-reply :deep(hr) { border-color: rgb(255 255 255 / 0.15); }
/* Wide tables scroll inside the reply instead of stretching it */
.agent-reply :deep(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 0.8125rem; overflow-wrap: normal; }
.agent-reply :deep(:is(th, td)) { border: 1px solid rgb(255 255 255 / 0.15); padding: 0.375rem 0.625rem; text-align: left; vertical-align: top; }
/* Keep equipment tags such as CHWP-1 on one line */
.agent-reply :deep(td:first-child) { white-space: nowrap; }
.agent-reply :deep(th) { background: rgb(255 255 255 / 0.06); font-weight: 600; }
</style>
