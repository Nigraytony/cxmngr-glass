<template>
  <div :class="compact ? 'space-y-3' : 'space-y-4'">
    <div
      v-if="compact"
      class="flex items-center gap-2 min-h-8"
    >
      <h4 class="text-sm font-semibold text-white">
        Comments
      </h4>
      <span class="text-xs text-white/60 tabular-nums">{{ list.length }}</span>
    </div>
    <!-- New comment input -->
    <div>
      <label
        :for="inputId"
        :class="compact ? 'sr-only' : 'block text-sm text-white/70 mb-1'"
      >Add a comment</label>
      <div class="flex items-start gap-3">
        <!-- current user avatar preview -->
        <div class="w-9 h-9 rounded-full overflow-hidden bg-white/10 border border-white/10 flex items-center justify-center text-white/80 shrink-0">
          <img
            v-if="avatarSrc"
            :src="avatarSrc"
            class="w-full h-full object-cover"
            alt="avatar"
          >
          <span
            v-else
            class="text-xs"
          >{{ initials }}</span>
        </div>
        <textarea
          :id="inputId"
          v-model="text"
          :rows="compact ? 2 : 3"
          class="flex-1 min-w-0 rounded-md p-2 bg-white/10 border border-white/20 placeholder-gray-400"
          :class="compact ? 'text-sm' : ''"
          :placeholder="placeholder"
        />
        <button
          :disabled="adding || !text.trim()"
          class="rounded-md bg-white/20 border border-white/30 hover:bg-white/30 disabled:opacity-60 disabled:cursor-not-allowed"
          :class="compact ? 'px-3 py-1.5 text-sm' : 'h-10 px-3 py-2'"
          @click="add"
        >
          {{ adding ? 'Adding…' : submitText }}
        </button>
      </div>
    </div>

    <!-- Comments list -->
    <div>
      <div
        v-if="!compact"
        class="block text-sm text-white/70 mb-1"
      >
        Existing comments
      </div>
      <div
        v-if="!list.length"
        :class="compact ? 'text-sm text-white/60' : 'text-white/60'"
      >
        No comments yet.
      </div>
      <ul
        v-else
        class="space-y-3"
      >
        <li
          v-for="(c, i) in list"
          :key="c._tempId || c._id || c.id || i"
          :class="compact ? '' : 'p-3 rounded-md bg-white/5 border border-white/10'"
        >
          <div class="flex items-start gap-3">
            <div class="w-9 h-9 rounded-full overflow-hidden bg-white/10 border border-white/10 flex items-center justify-center text-white/80 shrink-0">
              <img
                v-if="avatarOf(c)"
                :src="avatarOf(c)"
                class="w-full h-full object-cover"
                alt="avatar"
              >
              <span
                v-else
                class="text-xs"
              >{{ initialsFromName(c.name) }}</span>
            </div>
            <div class="flex-1 min-w-0">
              <div
                class="flex gap-x-3"
                :class="compact ? 'flex-wrap items-baseline' : 'items-center justify-between'"
              >
                <div class="text-sm font-medium text-white truncate">
                  {{ displayName(c) }}
                </div>
                <div class="text-xs text-white/60 whitespace-nowrap">
                  {{ formatDateTime(c.createdAt) }}
                </div>
              </div>
              <div class="text-sm text-white/90 mt-1 whitespace-pre-line break-words">
                <template v-if="editingIndex === i">
                  <textarea
                    v-model="editText"
                    rows="3"
                    class="w-full rounded-md p-2 bg-white/10 border border-white/20 placeholder-gray-400"
                  />
                  <div class="mt-2 flex items-center gap-2">
                    <button
                      class="px-2 py-1 text-xs rounded-md bg-white/5 border border-white/15 hover:bg-white/10"
                      @click="cancelEdit"
                    >
                      Cancel
                    </button>
                    <button
                      :disabled="savingEdit || !editText.trim()"
                      class="px-2 py-1 text-xs rounded-md bg-white/10 border border-white/20 hover:bg-white/15 disabled:opacity-60 disabled:cursor-not-allowed"
                      @click="saveEdit(i, c)"
                    >
                      {{ savingEdit ? 'Saving…' : 'Save' }}
                    </button>
                  </div>
                </template>
                <template v-else>
                  {{ c.text }}
                </template>
              </div>

              <div :class="compact ? 'mt-1 flex items-center gap-3' : 'mt-2 flex items-center gap-2'">
                <button
                  v-if="allowEdit && canEditComment(c) && editingIndex !== i"
                  :class="linkClass"
                  @click="startEdit(i, c)"
                >
                  Edit
                </button>
                <button
                  v-if="allowDelete && (canRemoveAny || isOwn(c))"
                  :disabled="deletingIndex === i"
                  :class="linkClass"
                  @click="remove(i, c)"
                >
                  {{ deletingIndex === i ? 'Removing…' : 'Remove' }}
                </button>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, computed } from 'vue'
import { useAuthStore } from '../stores/auth'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  placeholder: { type: String, default: 'Write a comment…' },
  submitText: { type: String, default: 'Add' },
  allowEdit: { type: Boolean, default: true },
  allowDelete: { type: Boolean, default: true },
  // Optional async hooks for persistence; if not provided, component only emits changes
  onAdd: { type: Function, default: null }, // (text) => Promise<Comment | void>
  onEdit: { type: Function, default: null }, // (comment, index, nextText) => Promise<Comment | void>
  onDelete: { type: Function, default: null }, // (comment, index) => Promise<void>
  canEdit: { type: Function, default: null },
  // People can always remove their own comments; others' only with edit access.
  canRemoveAny: { type: Boolean, default: true },
  // For a card in a list: comments first, and lighter controls.
  compact: { type: Boolean, default: false },
})

const inputId = `comment-${Math.random().toString(36).slice(2, 8)}`
const linkClass = computed(() => props.compact
  ? 'text-xs text-white/60 hover:text-white hover:underline disabled:opacity-60'
  : 'px-2 py-1 text-xs rounded-md bg-white/10 border border-white/20 hover:bg-white/15 disabled:opacity-60 disabled:cursor-not-allowed')

const emit = defineEmits(['update:modelValue', 'added', 'edited', 'deleted'])

const list = ref([ ...props.modelValue ])
watch(() => props.modelValue, (nv) => {
  list.value = [ ...(nv || []) ]
  if (editingIndex.value >= list.value.length) cancelEdit()
})

const auth = useAuthStore()
const text = ref('')
const adding = ref(false)
const deletingIndex = ref(-1)
const editingIndex = ref(-1)
const editText = ref('')
const savingEdit = ref(false)

const avatarSrc = computed(() => (auth.user?.avatar || auth.user?.contact?.avatar || ''))
const initials = computed(() => {
  const f = auth.user?.firstName || ''
  const l = auth.user?.lastName || ''
  if (f && l) return `${f[0]}${l[0]}`.toUpperCase()
  if (f) return f.slice(0,2).toUpperCase()
  return (auth.user?.email || '?').slice(0,2).toUpperCase()
})

function formatDateTime(d) { if (!d) return ''; try { return new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) } catch (e) { return String(d) } }
// Comments written offline carry no picture yet; your own is known.
function avatarOf(c) { return c?.avatar || (isOwn(c) ? avatarSrc.value : '') }
function displayName(c) { return (c && (c.name || '')) || 'Anonymous' }
function initialsFromName(n) {
  if (!n) return '?'
  const parts = String(n).trim().split(/\s+/).filter(Boolean)
  const first = parts[0]?.[0] || ''
  const last = (parts.length > 1 ? parts[parts.length - 1][0] : '') || ''
  return (first + last).toUpperCase() || '?'
}

function normalizeId(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v.trim()
  try { return String(v).trim() } catch (e) { return '' }
}

function commentUserId(c) {
  if (!c || typeof c !== 'object') return ''
  return normalizeId(c.userId || c.user?._id || c.user?.id)
}

const currentUserId = computed(() => normalizeId(auth.user?._id || auth.user?.id))

function canEditComment(c) {
  try {
    if (props.canEdit) return Boolean(props.canEdit(c))
  } catch (e) { /* ignore */ }
  return isOwn(c)
}

function isOwn(c) {
  const uid = commentUserId(c)
  return Boolean(uid && currentUserId.value && uid === currentUserId.value)
}

function startEdit(i, c) {
  if (!canEditComment(c)) return
  editingIndex.value = i
  editText.value = String(c?.text || '')
}

function cancelEdit() {
  editingIndex.value = -1
  editText.value = ''
  savingEdit.value = false
}

async function saveEdit(i, c) {
  const nextText = String(editText.value || '').trim()
  if (!nextText) return
  if (!c || typeof c !== 'object') return

  const idx = typeof i === 'number' ? i : -1
  if (idx < 0 || idx >= list.value.length) return

  const before = list.value[idx]
  const beforeText = String(before?.text || '')
  if (beforeText.trim() === nextText) {
    cancelEdit()
    return
  }

  // optimistic local update
  const next = [ ...list.value ]
  next[idx] = { ...before, text: nextText }
  list.value = next

  try {
    savingEdit.value = true
    if (props.onEdit) {
      const saved = await props.onEdit(c, idx, nextText)
      emit('edited', saved || next[idx])
    } else {
      emit('update:modelValue', next)
      emit('edited', next[idx])
    }
    cancelEdit()
  } catch (e) {
    // rollback on failure
    list.value = [ ...next ]
    list.value[idx] = before
    savingEdit.value = false
    throw e
  }
}

async function add() {
  const t = (text.value || '').trim()
  if (!t) return
  const c = {
    userId: auth.user?._id || auth.user?.id || '',
    name: `${auth.user?.firstName || ''} ${auth.user?.lastName || ''}`.trim() || (auth.user?.email || 'Anonymous'),
    avatar: auth.user?.avatar || auth.user?.contact?.avatar || '',
    text: t,
    createdAt: new Date().toISOString(),
    _tempId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  }
  try {
    adding.value = true
    if (props.onAdd) {
      const saved = await props.onAdd(t)
      // parent handler will update modelValue; we only clear input
      emit('added', saved || c)
    } else {
      list.value = [ ...list.value, c ]
      emit('update:modelValue', list.value)
      emit('added', c)
    }
    text.value = ''
  } finally {
    adding.value = false
  }
}

async function remove(i, c) {
  try {
    if (editingIndex.value === i) cancelEdit()
    deletingIndex.value = i
    if (props.onDelete) {
      await props.onDelete(c, i)
      emit('deleted', c)
    } else {
      const next = [ ...list.value ]
      next.splice(i, 1)
      list.value = next
      emit('update:modelValue', next)
      emit('deleted', c)
    }
  } finally {
    deletingIndex.value = -1
  }
}
</script>
