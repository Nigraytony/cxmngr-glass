<template>
  <Modal
    :model-value="modelValue"
    panel-class="max-w-3xl"
    main-class="max-h-[65vh] overflow-y-auto pr-1"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <h2 class="text-lg font-semibold">
        Finish checking in
      </h2>
      <p class="mt-1 pr-8 text-sm text-white/70">
        These changes need a decision from you. They stay on this device until then.
      </p>
    </template>

    <div class="space-y-4 text-white">
      <section
        v-for="{ op, name } in store.stuck"
        :key="op.id"
        class="rounded-xl border border-white/10 bg-white/5 p-4"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="min-w-0 break-words font-medium">
            <span class="text-xs uppercase tracking-wide text-white/50">{{ ENTITY[op.entity] }}</span>
            {{ name }}
          </h3>
          <div
            v-if="op.review?.kind === 'fields' && op.review.conflicts.length > 1"
            class="flex gap-3 text-xs"
          >
            <button
              class="text-white/70 underline hover:text-white"
              @click="pickAll(op, 'mine')"
            >
              Use all mine
            </button>
            <button
              class="text-white/70 underline hover:text-white"
              @click="pickAll(op, 'theirs')"
            >
              Use all from the server
            </button>
          </div>
        </div>

        <template v-if="op.review?.kind === 'fields'">
          <p class="mt-1 text-sm text-white/60">
            You and a teammate changed the same thing. Which should be kept?
          </p>
          <fieldset
            v-for="c in op.review.conflicts"
            :key="c.path"
            class="mt-3"
          >
            <legend class="text-sm text-white/80">
              {{ c.label }}
            </legend>
            <div class="mt-1 grid gap-2 sm:grid-cols-2">
              <label
                v-for="side in SIDES"
                :key="side.pick"
                :class="optionClass(picks[key(op, c.path)] === side.pick)"
              >
                <span class="flex items-center gap-2 text-xs text-white/60">
                  <input
                    v-model="picks[key(op, c.path)]"
                    type="radio"
                    :name="key(op, c.path)"
                    :value="side.pick"
                  >
                  {{ side.label }}
                </span>
                <span class="mt-1 block max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">{{ show(c[side.pick], c.path) }}</span>
              </label>
            </div>
          </fieldset>
        </template>

        <fieldset
          v-else
          class="mt-1"
        >
          <legend class="text-sm text-white/60">
            {{ problem(op) }}
          </legend>
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <label
              v-for="o in options(op)"
              :key="o.value"
              :class="optionClass(picks[key(op)] === o.value)"
            >
              <span class="flex items-center gap-2 text-sm">
                <input
                  v-model="picks[key(op)]"
                  type="radio"
                  :name="key(op)"
                  :value="o.value"
                >
                {{ o.label }}
              </span>
            </label>
          </div>
        </fieldset>
      </section>

      <section
        v-for="p in store.stuckPhotos"
        :key="p.localId"
        class="flex gap-4 rounded-xl border border-white/10 bg-white/5 p-4"
      >
        <img
          :src="p.data"
          :alt="p.filename"
          class="h-20 w-20 shrink-0 rounded-lg object-cover"
        >
        <fieldset class="min-w-0 flex-1">
          <legend class="break-words text-sm text-white/60">
            {{ p.filename }} wasn't uploaded: {{ p.error }}
          </legend>
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <label
              v-for="o in RETRY"
              :key="o.value"
              :class="optionClass(picks[p.localId] === o.value)"
            >
              <span class="flex items-center gap-2 text-sm">
                <input
                  v-model="picks[p.localId]"
                  type="radio"
                  :name="p.localId"
                  :value="o.value"
                >
                {{ o.label }}
              </span>
            </label>
          </div>
          <a
            :href="p.data"
            :download="p.filename"
            class="mt-2 inline-block text-xs text-white/70 underline hover:text-white"
          >Save a copy</a>
        </fieldset>
      </section>
    </div>

    <template #footer>
      <div class="flex flex-wrap items-center justify-end gap-3 text-white">
        <span
          v-if="unanswered"
          class="mr-auto text-sm text-white/60"
        >{{ unanswered }} left to decide</span>
        <button
          class="rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-sm hover:bg-white/15"
          @click="emit('update:modelValue', false)"
        >
          Decide later
        </button>
        <button
          class="rounded-lg border border-emerald-400/30 bg-emerald-600/70 px-3 py-2 text-sm font-medium hover:bg-emerald-600/80 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="Boolean(unanswered) || saving || !store.isOnline"
          @click="finish"
        >
          Finish check-in
        </button>
      </div>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import Modal from './Modal.vue'
import { useOfflineStore } from '../stores/offline'
import { useSpacesStore } from '../stores/spaces'
import { useUiStore } from '../stores/ui'
import { useProjectStore } from '../stores/project'
import { db, type OutboxOp } from '../data/db'
import type { Choice, Pick } from '../data/merge'
import { describeValue } from '../utils/describeValue'

defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void; (e: 'done'): void }>()

const store = useOfflineStore()
const spaces = useSpacesStore()
const projectStore = useProjectStore()
const ui = useUiStore()
const saving = ref(false)

const ENTITY = { activity: 'Activity', issue: 'Issue', equipment: 'Equipment', action: 'Action', space: 'Space', system: 'System', task: 'Task' }
const SIDES: Array<{ pick: Pick; label: string }> = [{ pick: 'mine', label: 'Yours' }, { pick: 'theirs', label: 'On the server' }]
const RETRY = [{ value: 'retry', label: 'Try again' }, { value: 'drop', label: 'Discard my change' }]

// Nothing is picked in advance: a wrong default would overwrite someone's work.
const picks = reactive<Record<string, string>>({})
const key = (op: OutboxOp, path = '') => `${op.id}:${path}`

const questions = computed(() => [
  ...store.stuck.flatMap(({ op }) => (op.review?.kind === 'fields' ? op.review.conflicts.map((c) => key(op, c.path)) : [key(op)])),
  ...store.stuckPhotos.map((p) => p.localId),
])
const unanswered = computed(() => questions.value.filter((k) => !picks[k]).length)

function pickAll(op: OutboxOp, pick: Pick) {
  if (op.review?.kind === 'fields') for (const c of op.review.conflicts) picks[key(op, c.path)] = pick
}

function problem(op: OutboxOp): string {
  if (op.review?.kind === 'deleted') return 'You edited this, but it was deleted from the project.'
  if (op.review?.kind === 'changed') return 'You deleted this, but someone changed it since.'
  return `This change wasn't accepted: ${op.error}`
}

function options(op: OutboxOp) {
  if (op.review?.kind === 'deleted') return [{ value: 'drop', label: 'Leave it deleted' }, { value: 'restore', label: 'Create it again with my edits' }]
  if (op.review?.kind === 'changed') return [{ value: 'drop', label: 'Keep it' }, { value: 'delete', label: 'Delete it anyway' }]
  return RETRY
}

function optionClass(picked: boolean) {
  return ['block cursor-pointer rounded-lg border p-3', picked ? 'border-emerald-400/60 bg-emerald-500/15' : 'border-white/10 bg-black/20 hover:bg-white/5']
}

// Links are stored as ids; show the names of the records.
const LINKS = new Set(['spaceId', 'parentSpace', 'systemId', 'parentSystem', 'activityId', 'assignee'])
const names = ref(new Map<string, string>())
onMounted(async () => {
  const rows = (await Promise.all([db.spaces.toArray(), db.systems.toArray(), db.activities.toArray()])).flat()
  const team: any[] = (projectStore.currentProject as any)?.team || []
  names.value = new Map([
    ...[...rows, ...spaces.items].map((r: any) => [String(r._id || r.id), r.title || r.name || r.tag] as [string, string]),
    ...team.map((m) => [String(m._id || m.id), [m.firstName, m.lastName].filter(Boolean).join(' ') || m.email] as [string, string]),
  ])
})

function show(value: unknown, path: string): string {
  return (LINKS.has(path) && value && names.value.get(String(value))) || describeValue(value)
}

async function finish() {
  saving.value = true
  try {
    for (const { op } of store.stuck) {
      if (op.review?.kind === 'fields') {
        const choices: Record<string, Choice> = {}
        for (const c of op.review.conflicts) choices[c.path] = { pick: picks[key(op, c.path)] as Pick, seen: c.seen }
        await store.chooseFields(op, choices)
        continue
      }
      const pick = picks[key(op)]
      if (pick === 'drop') await store.dropChange(op)
      else if (pick === 'restore') await store.restoreRecord(op)
      else if (pick === 'delete') await store.deleteAnyway(op)
    }
    for (const p of store.stuckPhotos) if (picks[p.localId] === 'drop') await store.dropPhoto(p.localId)
    emit('update:modelValue', false)
    emit('done')
  } catch (e: any) {
    ui.showError(e?.message || 'Your answers could not be saved')
  } finally {
    saving.value = false
  }
}
</script>
