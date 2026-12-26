<template>
  <ol
    class="space-y-1 text-xs"
    aria-label="Checklist"
  >
    <li
      v-for="(s, i) in steps"
      :key="i"
      class="flex items-start gap-2"
      :class="s.status === 'done' ? 'text-white/50' : s.status === 'in_progress' ? 'text-white' : 'text-white/70'"
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="mt-px h-3.5 w-3.5 shrink-0"
        :class="s.status === 'done' ? 'text-emerald-300' : s.status === 'in_progress' ? 'text-indigo-300' : 'text-white/40'"
      >
        <circle
          cx="8"
          cy="8"
          r="6"
        />
        <path
          v-if="s.status === 'done'"
          d="M5.5 8.2l1.8 1.8 3.4-3.8"
        />
        <circle
          v-else-if="s.status === 'in_progress'"
          cx="8"
          cy="8"
          r="2.5"
          fill="currentColor"
          stroke="none"
          :class="{ 'motion-safe:animate-pulse': running }"
        />
      </svg>
      <span class="break-words min-w-0">{{ s.title }}<span class="sr-only"> ({{ s.status === 'done' ? 'done' : s.status === 'in_progress' ? 'in progress' : 'not started' }})</span></span>
    </li>
  </ol>
</template>

<script setup lang="ts">
import type { PlanStep } from '../../stores/agent'

defineProps<{ steps: PlanStep[]; running?: boolean }>()
</script>
