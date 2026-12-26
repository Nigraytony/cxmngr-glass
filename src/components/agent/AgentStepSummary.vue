<template>
  <div v-if="summary" class="text-xs space-y-2 px-1">
    <!-- Failures come first and are never folded away -->
    <ul
      v-if="summary.failures.length"
      class="rounded-lg border border-red-400/30 bg-red-500/10 text-red-300 px-3 py-2 space-y-1"
    >
      <li v-for="(s, i) in summary.failures" :key="i" class="break-words">
        {{ attempted(s) }} failed<template v-if="stepName(s)"> · {{ stepName(s) }}</template>: {{ s.error }}
      </li>
    </ul>

    <div v-if="summary.headline">
      <p class="text-white/80">
        <span class="font-medium">{{ summary.headline }}</span>
        <span v-if="summary.detail" class="text-white/50"> · {{ summary.detail }}</span>
      </p>
      <p v-if="summary.records.length" class="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        <template v-for="r in shownRecords" :key="r.id">
          <RouterLink
            v-if="r.link"
            :to="r.link"
            class="text-indigo-300 hover:text-indigo-200 hover:underline break-words"
          >{{ r.name }}</RouterLink>
          <span v-else class="text-white/50 break-words">{{ r.name }}</span>
        </template>
        <button
          v-if="summary.records.length > shownRecords.length"
          type="button"
          class="text-white/50 hover:text-white/80"
          @click="showAllRecords = true"
        >+{{ summary.records.length - shownRecords.length }} more</button>
      </p>
    </div>

    <details class="group">
      <summary class="cursor-pointer select-none text-white/50 hover:text-white/80 w-fit">
        <span class="group-open:hidden">{{ stepsLabel }}</span>
        <span class="hidden group-open:inline">Hide steps</span>
      </summary>
      <ol class="mt-1.5 max-h-72 overflow-y-auto border-l border-white/10 pl-3 space-y-1 text-white/70 [color-scheme:dark]">
        <li
          v-for="(s, i) in summary.steps"
          :key="i"
          class="break-words"
          :class="{ 'text-red-300': !s.success, 'text-white/50': s.success && s.kind === 'read' }"
        >
          {{ s.success ? s.label : `${attempted(s)} failed` }}<template v-if="stepName(s)"> · {{ stepName(s) }}</template><template v-if="s.detail"> — {{ s.detail }}</template>
        </li>
      </ol>
    </details>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { summarizeSteps } from '../../utils/agentSummary'

const props = defineProps({
  steps: { type: Array, default: () => [] },
})

const MAX_RECORDS = 24
const showAllRecords = ref(false)

const summary = computed(() => summarizeSteps(props.steps))
const shownRecords = computed(() =>
  showAllRecords.value ? summary.value.records : summary.value.records.slice(0, MAX_RECORDS)
)
const stepsLabel = computed(() => {
  const n = summary.value.steps.length
  return n === 1 ? 'Show 1 step' : `Show all ${n} steps`
})

// "Created equipment failed" reads as if it worked, so name the attempt instead.
function attempted(s) {
  const words = s.tool.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function stepName(s) {
  if (s.name) return s.name
  if (s.kind === 'read' && s.count != null) return `${s.count} found`
  return s.targets.map((t) => t.name).filter(Boolean).join(', ')
}
</script>
