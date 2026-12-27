<template>
  <div class="rounded-xl border border-white/15 bg-white/5">
    <div class="flex flex-wrap items-center gap-2 p-2 border-b border-white/10">
      <input
        v-model="search"
        type="search"
        :placeholder="`Search ${label.toLowerCase()}…`"
        :aria-label="`Search ${label.toLowerCase()}`"
        class="flex-1 min-w-[10rem] px-3 py-1.5 rounded-md bg-white/10 border border-white/15 text-white text-sm"
      >
      <span class="text-xs text-white/60">{{ modelValue.length }} selected</span>
      <button
        type="button"
        class="px-2 py-1 rounded bg-white/10 border border-white/15 text-xs text-white/80 hover:text-white disabled:opacity-40"
        :disabled="!shown.length"
        @click="selectShown"
      >
        Select {{ search.trim() ? 'found' : 'all' }}
      </button>
      <button
        type="button"
        class="px-2 py-1 rounded bg-white/10 border border-white/15 text-xs text-white/80 hover:text-white disabled:opacity-40"
        :disabled="!modelValue.length"
        @click="emit('update:modelValue', [])"
      >
        Clear
      </button>
    </div>
    <div class="max-h-72 overflow-y-auto p-1">
      <p
        v-if="loading"
        class="p-3 text-sm text-white/60"
      >
        Loading {{ label.toLowerCase() }}…
      </p>
      <p
        v-else-if="failed"
        class="p-3 text-sm text-red-200"
      >
        The list could not be loaded.
        <button
          type="button"
          class="underline"
          @click="load"
        >
          Try again
        </button>
      </p>
      <p
        v-else-if="!shown.length"
        class="p-3 text-sm text-white/60"
      >
        {{ items.length ? 'Nothing matches your search.' : `This project has no ${label.toLowerCase()}.` }}
      </p>
      <label
        v-for="i in shown"
        v-else
        :key="i.id"
        class="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-white/10 text-sm text-white/85 cursor-pointer"
      >
        <input
          type="checkbox"
          class="accent-emerald-400 shrink-0"
          :checked="chosen.has(i.id)"
          @change="toggle(i.id)"
        >
        <span
          class="flex-1 min-w-0 truncate"
          :title="i.label"
        >{{ i.label }}</span>
        <span class="shrink-0 text-xs text-white/50">{{ i.status }}</span>
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ENTITY_LABELS } from '../../reports/data/columns'
import { fetchEntityRows } from '../../reports/data/fetchRows'
import { recordId, recordLabel, type RecordEntity } from '../../reports/definitions/records'

const props = defineProps<{ entity: RecordEntity; projectId: string; modelValue: string[] }>()
const emit = defineEmits<{ (e: 'update:modelValue', ids: string[]): void }>()

const label = computed(() => ENTITY_LABELS[props.entity])
const items = ref<Array<{ id: string; label: string; status: string }>>([])
const search = ref('')
const loading = ref(false)
const failed = ref(false)

const chosen = computed(() => new Set(props.modelValue))
const shown = computed(() => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  return items.value.filter((i) => words.every((w) => `${i.label} ${i.status}`.toLowerCase().includes(w)))
})

async function load() {
  const { entity, projectId } = props
  loading.value = true
  failed.value = false
  items.value = []
  try {
    const { rows } = await fetchEntityRows(entity, projectId)
    if (entity !== props.entity || projectId !== props.projectId) return
    items.value = rows
      .map((r) => ({ id: recordId(r), label: recordLabel(entity, r), status: String(r?.status || '') }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
  } catch (e) {
    if (entity === props.entity) failed.value = true
  } finally {
    if (entity === props.entity) loading.value = false
  }
}
watch(() => [props.entity, props.projectId], () => { search.value = ''; load() }, { immediate: true })

/** Keep the list's order, which is the order the reports are printed in. */
function choose(ids: Set<string>) {
  emit('update:modelValue', items.value.filter((i) => ids.has(i.id)).map((i) => i.id))
}
function toggle(id: string) {
  const next = new Set(chosen.value)
  if (!next.delete(id)) next.add(id)
  choose(next)
}
function selectShown() {
  choose(new Set([...chosen.value, ...shown.value.map((i) => i.id)]))
}
</script>
