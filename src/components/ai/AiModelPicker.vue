<template>
  <div
    ref="root"
    class="relative"
    @focusout="onFocusOut"
  >
    <button
      :id="id"
      ref="trigger"
      type="button"
      class="w-full px-3 pr-10 py-2 rounded-md bg-white/10 border border-white/20 text-left truncate"
      aria-haspopup="listbox"
      :aria-expanded="open"
      @click="toggle"
      @keydown.down.prevent="show"
    >
      <span v-if="modelValue">{{ selected ? selected.name : modelValue }}</span>
      <span
        v-else
        class="text-white/50"
      >Choose a model</span>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
        class="pointer-events-none absolute right-3 top-3 h-4 w-4 text-white/70"
      ><path
        d="M6 9l6 6 6-6"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      /></svg>
    </button>

    <div
      v-if="open"
      class="absolute z-30 mt-1 w-full min-w-[18rem] rounded-md border border-white/20 bg-slate-900 shadow-xl [color-scheme:dark]"
    >
      <input
        ref="search"
        v-model="query"
        type="text"
        role="combobox"
        aria-expanded="true"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="options.length ? `${id}-${active}` : undefined"
        aria-label="Search models"
        autocomplete="off"
        placeholder="Search, or type a model ID"
        class="w-full px-3 py-2 bg-transparent border-0 border-b border-white/10 rounded-t-md text-sm placeholder-white/40 focus:ring-0"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
        @keydown.enter.prevent="pick(options[active])"
        @keydown.esc.prevent.stop="close"
      >
      <ul
        :id="`${id}-list`"
        ref="list"
        role="listbox"
        aria-label="Models"
        class="max-h-72 overflow-y-auto py-1 text-sm"
      >
        <li
          v-for="(m, i) in options"
          :id="`${id}-${i}`"
          :key="m.id"
          role="option"
          :aria-selected="m.id === modelValue"
          class="px-3 py-1.5 cursor-pointer"
          :class="i === active ? 'bg-white/10' : ''"
          @mousemove="active = i"
          @mousedown.prevent="pick(m)"
        >
          <div class="flex items-baseline justify-between gap-3">
            <span
              class="truncate"
              :class="m.id === modelValue ? 'text-white font-medium' : 'text-white/90'"
            >{{ m.custom ? `Use “${m.id}”` : m.name }}</span>
            <span
              v-if="m.id === defaultModel"
              class="shrink-0 text-xs text-emerald-300"
            >Recommended</span>
          </div>
          <div
            v-if="details(m)"
            class="text-xs text-white/50 truncate"
          >
            {{ details(m) }}
          </div>
        </li>
      </ul>
      <p
        v-if="note"
        class="px-3 py-2 text-xs text-white/60 border-t border-white/10"
      >
        {{ note }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { filterModels, modelDetails, type AiModel } from '../../utils/aiModels'

const props = withDefaults(defineProps<{
  id: string
  modelValue: string
  models: AiModel[]
  defaultModel?: string
  loading?: boolean
  error?: string
}>(), { defaultModel: '', loading: false, error: '' })

const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const open = ref(false)
const query = ref('')
const active = ref(0)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)

const selected = computed(() => props.models.find((m) => m.id === props.modelValue))
const matches = computed(() => filterModels(props.models, query.value, props.defaultModel))
const options = computed(() => matches.value.options)
const note = computed(() => {
  if (props.loading) return 'Loading models…'
  if (props.error) return props.error
  if (matches.value.hidden) return `${matches.value.hidden} more. Type to narrow the list.`
  return ''
})
const details = modelDetails

watch(query, () => { active.value = 0 })
watch(active, async (i) => {
  await nextTick()
  list.value?.children[i]?.scrollIntoView?.({ block: 'nearest' })
})

async function show() {
  query.value = ''
  open.value = true
  active.value = Math.max(0, options.value.findIndex((m) => m.id === props.modelValue))
  await nextTick()
  search.value?.focus()
}
function close() {
  open.value = false
  trigger.value?.focus()
}
function toggle() {
  if (open.value) close()
  else show()
}
function move(step: number) {
  const n = options.value.length
  if (n) active.value = (active.value + step + n) % n
}
function pick(m?: AiModel) {
  if (!m) return
  emit('update:modelValue', m.id)
  close()
}
function onFocusOut(e: FocusEvent) {
  if (!root.value?.contains(e.relatedTarget as Node | null)) open.value = false
}
</script>
