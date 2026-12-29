<template>
  <div
    class="absolute left-0 right-0 z-50 pointer-events-none"
    :style="{ top: top, transform: transformStyle }"
  >
    <div
      v-if="show"
      class="flex justify-center"
    >
      <div
        :class="cardClasses"
        class="max-w-3xl w-full mx-6 rounded-lg p-3 shadow-lg backdrop-blur-md pointer-events-auto flex items-center justify-between gap-4"
      >
        <div
          class="flex-1 text-sm"
          role="status"
          aria-live="polite"
        >
          {{ message }}
        </div>
        <RouterLink
          v-if="actionLabel && actionTo"
          :to="actionTo"
          class="px-3 py-1.5 rounded-md border text-xs font-medium"
          :class="variant === 'yellow' || variant === 'warning' ? 'bg-black/10 hover:bg-black/20 border-black/20 text-gray-900' : 'bg-white/15 hover:bg-white/25 border-white/20 text-white'"
          @click="onAction"
        >
          {{ actionLabel }}
        </RouterLink>
        <button
          :aria-label="closeLabel"
          :class="closeClass"
          @click="close"
        >
          ✕
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, watch, onBeforeUnmount } from 'vue'

const props = defineProps({
  message: { type: String, default: '' },
  show: { type: Boolean, default: false },
  top: { type: String, default: '4rem' },
  variant: { type: String, default: 'white' }, // 'white'|'yellow'|'success'|'error'
  duration: { type: Number, default: 2500 },
  actionLabel: { type: String, default: '' },
  actionTo: { type: String, default: '' },
})
const emit = defineEmits(['update:show', 'close'])

let timeoutId = null

watch(() => props.show, (v) => {
  if (v) {
    if (timeoutId) clearTimeout(timeoutId)
    timeoutId = setTimeout(() => {
      emit('update:show', false)
      emit('close', { reason: 'timeout' })
    }, props.duration)
  } else {
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = null }
  }
})

onBeforeUnmount(() => { if (timeoutId) clearTimeout(timeoutId) })

function close() {
  emit('update:show', false)
  emit('close', { reason: 'dismiss' })
}

function onAction() {
  emit('update:show', false)
  emit('close', { reason: 'action' })
}

const cardClasses = computed(() => {
  switch (props.variant) {
    case 'yellow':
    case 'warning':
      // Dark on solid yellow: readable over both the dark app and the light pages
      return 'bg-yellow-300 text-gray-900 border border-yellow-500'
    case 'success':
      // green success toast
      return 'bg-green-700/70 text-white border border-green-600/60'
    case 'error':
      // red error toast
      return 'bg-red-700/70 text-white border border-red-600/60'
    case 'info':
      // blue info toast
      return 'bg-blue-700/70 text-white border border-blue-600/60'
    default:
      // default white frosted
      return 'bg-white/20 text-white border border-white/20 backdrop-blur-md'
  }
})

const closeClass = computed(() => {
  if (props.variant === 'yellow' || props.variant === 'warning') return 'text-gray-900/80 hover:text-gray-900 ml-3'
  return 'text-white/80 hover:text-white ml-3'
})
const closeLabel = computed(() => 'Close toast')

const transformStyle = computed(() => {
  // If top is centered (e.g. '50vh' or '50%'), translateY(-50%) to visually center the toast
  if (typeof props.top === 'string' && (props.top.includes('50vh') || props.top.includes('50%'))) {
    return 'translateY(-50%)'
  }
  return ''
})
</script>
