<script setup lang="ts">
// One issue in the Issues list. What the actions do is up to the page; photos
// and comments go in the default slot and show while the card is expanded.
import { computed } from 'vue'

export interface IssueCardOpr { id: string; rank: number | string; text: string; status?: string }

const props = defineProps<{
  id: string
  number?: number | string | null
  title: string
  type?: string
  status?: string
  priority?: string
  description?: string
  recommendation?: string
  overdueDays?: number
  /** Label and value, in the order to show them; empty ones are left out. */
  details: Array<{ label: string; value?: string | null }>
  oprItems?: IssueCardOpr[]
  oprCount?: number
  closed?: boolean
  busy?: boolean
  selected?: boolean
  expanded?: boolean
  /** Left out when not known. */
  photoCount?: number
  commentCount?: number
}>()

defineEmits<{
  (e: 'open'): void
  (e: 'view'): void
  (e: 'edit'): void
  (e: 'delete'): void
  (e: 'toggle-selected'): void
  (e: 'toggle-closed'): void
  (e: 'toggle-expanded'): void
  (e: 'open-opr', item: IssueCardOpr): void
}>()

const shownDetails = computed(() => props.details.filter((d) => String(d.value || '').trim()))

const NEUTRAL = 'bg-white/10 text-white/80 border-white/15'
const statusClass = computed(() => {
  const s = String(props.status || '').toLowerCase()
  if (s === 'open') return 'bg-sky-500/15 text-sky-200 border-sky-400/40'
  if (s === 'in progress' || s === 'in_progress' || s === 'pending') return 'bg-amber-500/15 text-amber-200 border-amber-400/40'
  if (s === 'resolved') return 'bg-emerald-500/15 text-emerald-200 border-emerald-400/40'
  if (s === 'canceled' || s === 'cancelled') return 'bg-rose-500/15 text-rose-200 border-rose-400/40'
  return NEUTRAL
})
const priorityDot = computed(() => {
  const p = String(props.priority || '').toLowerCase()
  if (p.includes('critical')) return 'bg-red-500'
  if (p.includes('high')) return 'bg-orange-400'
  if (p.includes('medium')) return 'bg-yellow-400'
  if (p.includes('low')) return 'bg-emerald-400'
  return 'bg-white/40'
})
const counts = computed(() => [
  { name: 'Photos', one: 'photo', count: props.photoCount, icon: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7ZM3 16l5-5 4 4 3-3 6 5' },
  { name: 'Comments', one: 'comment', count: props.commentCount, icon: 'M4 5h16v11H11l-5 4v-4H4V5Z' },
])
const toggleLabel = computed(() => {
  const known = counts.value.filter((c) => c.count !== undefined).map((c) => `${c.count} ${c.one}${c.count === 1 ? '' : 's'}`)
  return [`${props.expanded ? 'Hide' : 'Show'} photos and comments`, known.join(', ')].filter(Boolean).join(': ')
})

// "in_progress" reads as "In progress".
function label(value?: string) {
  const s = String(value || '').replace(/_/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const badge = 'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium'
const iconButton = 'h-8 w-8 grid place-items-center rounded-md text-white/70 hover:text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40'
const textButton = 'h-8 inline-flex items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:opacity-50'
</script>

<template>
  <article
    class="rounded-xl border bg-white/[0.07] shadow-sm"
    :class="selected ? 'border-emerald-400/50' : 'border-white/10'"
    :aria-label="`Issue ${number ?? ''}: ${title}`"
  >
    <div class="p-4">
      <div class="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div class="flex min-w-0 items-start gap-3">
          <input
            type="checkbox"
            class="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border-white/20 bg-white/10 accent-emerald-500"
            :checked="selected"
            :aria-label="`Select issue #${number ?? ''} for export`"
            title="Select for export"
            @click.stop="$emit('toggle-selected')"
          >
          <div class="min-w-0">
            <h3 class="text-base font-semibold leading-6 text-white break-words">
              <span class="mr-1.5 font-medium text-white/60 tabular-nums">#{{ number ?? '–' }}</span>
              <router-link
                :to="`/app/issues/${id}`"
                class="hover:underline underline-offset-4"
                @click="$emit('open')"
              >
                {{ title }}
              </router-link>
            </h3>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <span
                v-if="status"
                :class="[badge, closed ? NEUTRAL : statusClass]"
              >{{ label(status) }}</span>
              <span
                v-if="priority"
                :class="[badge, NEUTRAL]"
              >
                <span
                  class="h-2 w-2 rounded-full"
                  :class="priorityDot"
                  aria-hidden="true"
                />{{ label(priority) }} priority
              </span>
              <span
                v-if="overdueDays"
                :class="[badge, 'bg-red-500/20 text-red-200 border-red-400/40']"
              >{{ overdueDays }} {{ overdueDays === 1 ? 'day' : 'days' }} overdue</span>
              <span
                v-if="type"
                class="text-xs text-white/70"
              >{{ label(type) }}</span>
            </div>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <button
            type="button"
            :class="[textButton, 'mr-1 bg-white/5 hover:bg-white/10 border-white/15 text-white/90']"
            :disabled="busy"
            @click="$emit('toggle-closed')"
          >
            {{ closed ? 'Reopen' : 'Close issue' }}
          </button>
          <button
            type="button"
            :class="iconButton"
            aria-label="Visit issue"
            title="Open the issue"
            @click="$emit('view')"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              class="h-4 w-4"
            >
              <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z" />
              <circle
                cx="12"
                cy="12"
                r="3"
              />
            </svg>
          </button>
          <button
            type="button"
            :class="iconButton"
            aria-label="Edit issue"
            title="Edit here"
            @click="$emit('edit')"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
              class="h-4 w-4"
            >
              <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
              <path d="M13 7l4 4" />
            </svg>
          </button>
          <button
            type="button"
            :class="[iconButton, 'hover:!text-red-200 hover:!bg-red-500/20']"
            aria-label="Delete issue"
            title="Delete"
            @click="$emit('delete')"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="h-4 w-4"
            >
              <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
            </svg>
          </button>
        </div>
      </div>

      <div class="md:pl-7">
        <p
          v-if="description"
          class="mt-3 max-w-[80ch] text-sm leading-relaxed text-white/85 break-words"
        >
          {{ description }}
        </p>
        <p
          v-if="recommendation"
          class="mt-2 max-w-[80ch] text-sm leading-relaxed text-white/85 break-words"
        >
          <span class="text-white/60">Recommendation:</span> {{ recommendation }}
        </p>

        <div
          v-if="oprItems?.length || oprCount"
          class="mt-3 flex flex-wrap items-center gap-2"
        >
          <span class="text-xs text-white/60">OPR</span>
          <button
            v-for="it in oprItems"
            :key="it.id"
            type="button"
            class="inline-flex max-w-[18rem] items-center gap-2 rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-xs text-white/85 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            :title="`Open OPR item: #${it.rank} ${it.text}`"
            @click="$emit('open-opr', it)"
          >
            <span class="shrink-0 text-emerald-200">#{{ it.rank }}</span>
            <span class="min-w-0 truncate">{{ it.text }}</span>
            <span
              v-if="it.status === 'archived'"
              class="shrink-0 text-white/60"
            >Archived</span>
          </button>
          <span
            v-if="!oprItems?.length"
            class="text-xs text-white/80"
          >{{ oprCount }} linked</span>
        </div>

        <dl
          v-if="shownDetails.length"
          class="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]"
        >
          <div
            v-for="d in shownDetails"
            :key="d.label"
            class="min-w-0"
          >
            <dt class="text-xs text-white/60">
              {{ d.label }}
            </dt>
            <dd class="mt-0.5 text-sm text-white/90 break-words">
              {{ d.value }}
            </dd>
          </div>
        </dl>
      </div>
    </div>

    <button
      type="button"
      class="flex w-full items-center gap-2 border-t border-white/10 px-4 py-2 text-left text-xs font-medium text-white/70 hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40 md:pl-11"
      :class="expanded ? '' : 'rounded-b-xl'"
      :aria-expanded="expanded ? 'true' : 'false'"
      :aria-label="toggleLabel"
      @click="$emit('toggle-expanded')"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="h-4 w-4 transition-transform"
        :class="expanded ? 'rotate-180' : ''"
        aria-hidden="true"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
      <span
        v-for="c in counts"
        :key="c.name"
        class="mr-2 inline-flex items-center gap-1.5"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="h-4 w-4"
          aria-hidden="true"
        >
          <path :d="c.icon" />
        </svg>
        {{ c.name }}
        <span
          v-if="c.count !== undefined"
          class="min-w-5 rounded-full border px-1.5 text-center leading-[1.125rem] tabular-nums"
          :class="c.count ? 'border-sky-600 bg-sky-700 font-semibold text-white' : 'border-white/10 text-white/60'"
        >{{ c.count }}</span>
      </span>
    </button>

    <div
      v-if="expanded"
      class="rounded-b-xl border-t border-white/10 bg-black/15 p-4 md:pl-11"
    >
      <slot />
    </div>
  </article>
</template>
