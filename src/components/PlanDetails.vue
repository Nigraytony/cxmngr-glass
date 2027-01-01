<template>
  <div class="p-3 rounded-lg bg-white/5 border border-white/10">
    <div class="flex items-center justify-between gap-3">
      <div class="font-medium text-white">
        {{ plan.name }}
      </div>
      <div class="text-white/80">
        {{ plan.price }}
      </div>
    </div>
    <p
      v-if="plan.summary"
      class="text-sm text-white/70 mt-1"
    >
      {{ plan.summary }}
    </p>
    <template v-if="included.length">
      <h4 class="mt-4 text-sm font-medium text-white">
        {{ current ? 'Your plan includes' : `${plan.name} includes` }}
      </h4>
      <ul class="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3 text-sm text-white/80">
        <li
          v-for="b in included"
          :key="b.label"
          class="flex gap-2"
        >
          <span
            class="text-emerald-400"
            aria-hidden="true"
          >✓</span>
          {{ b.label }}
        </li>
      </ul>
    </template>
    <template v-if="missing.length">
      <h4 class="mt-4 text-sm font-medium text-white">
        Not included
      </h4>
      <ul class="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3 text-sm text-white/60">
        <li
          v-for="b in missing"
          :key="b.label"
          class="flex gap-2"
        >
          <span aria-hidden="true">–</span>
          {{ b.label }}
        </li>
      </ul>
    </template>
    <!-- The OPR Workshop is bought once per project; OPR Items come with every plan. -->
    <h4 class="mt-4 text-sm font-medium text-white">
      {{ hasOpr ? 'Added to this project' : 'Optional add-on' }}
    </h4>
    <p class="mt-2 flex gap-2 text-sm text-white/80">
      <span
        :class="hasOpr ? 'text-emerald-400' : ''"
        aria-hidden="true"
      >{{ hasOpr ? '✓' : '+' }}</span>
      <span>
        OPR Workshop<template v-if="!hasOpr">: $99 once per project, on any plan.
          <RouterLink
            v-if="canBuy"
            :to="{ name: 'opr' }"
            class="underline"
          >View add-on</RouterLink>
        </template>
      </span>
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { PlanBenefit } from '../utils/planBenefits'

const props = defineProps<{
  plan: { name: string; price?: string; summary?: string; benefits?: PlanBenefit[] }
  current?: boolean
  hasOpr?: boolean
  canBuy?: boolean
}>()
const included = computed(() => (props.plan.benefits || []).filter((b) => b.included))
const missing = computed(() => (props.plan.benefits || []).filter((b) => !b.included))
</script>
