<template>
  <section class="space-y-4 relative">
    <BreadCrumbs
      :items="[
        { text: 'Dashboard', to: '/app' },
        { text: 'Custom Reports', to: { name: 'custom-reports' } },
      ]"
      title="Custom Reports"
    />

    <!-- Toolbar -->
    <div class="rounded-2xl p-3 bg-white/6 backdrop-blur-xl border border-white/10 flex flex-wrap items-center gap-3">
      <select
        v-model="selectedSavedId"
        class="px-2 py-1.5 rounded-md bg-white/10 border border-white/20 text-white/90 text-sm min-w-[14rem]"
        @change="onPickSaved"
      >
        <option value="">
          — new report —
        </option>
        <option
          v-for="r in saved"
          :key="r._id"
          :value="String(r._id)"
        >
          {{ r.name }}
        </option>
      </select>
      <input
        v-model="name"
        type="text"
        placeholder="Report name…"
        class="flex-1 min-w-[12rem] px-3 py-1.5 rounded-md bg-white/10 border border-white/20 text-white text-sm"
        @input="markDirty"
      >
      <select
        v-model="orientation"
        class="px-2 py-1.5 rounded-md bg-white/10 border border-white/20 text-white/90 text-sm"
        @change="markDirty"
      >
        <option value="portrait">
          Portrait
        </option>
        <option value="landscape">
          Landscape
        </option>
      </select>
      <span
        v-if="dirty"
        class="text-xs text-amber-300"
      >Unsaved changes</span>
      <span class="flex-1" />
      <button
        class="px-3 py-1.5 rounded-md bg-indigo-500/30 border border-indigo-400/40 hover:bg-indigo-500/40 text-white text-sm disabled:opacity-50"
        :disabled="working || !dirty"
        @click="saveReport"
      >
        {{ working ? 'Working…' : 'Save' }}
      </button>
      <button
        v-if="selectedSavedId"
        class="px-3 py-1.5 rounded-md bg-red-500/15 border border-red-400/30 text-red-200 hover:bg-red-500/25 text-sm disabled:opacity-50"
        :disabled="working"
        @click="deleteReport"
      >
        Delete…
      </button>
      <button
        class="px-3 py-1.5 rounded-md bg-white/10 border border-white/20 text-white/90 hover:bg-white/15 text-sm disabled:opacity-50"
        :disabled="working || !tableBlockCount"
        :title="tableBlockCount ? 'One sheet per table block' : 'Add a table block first'"
        @click="exportXlsx"
      >
        XLSX
      </button>
      <button
        class="px-3 py-1.5 rounded-md bg-emerald-500/25 border border-emerald-400/40 text-emerald-100 hover:bg-emerald-500/35 text-sm disabled:opacity-50"
        :disabled="working || !blocks.length"
        @click="generatePdf"
      >
        {{ working ? (progress || 'Generating…') : 'Generate PDF' }}
      </button>
      <div
        class="w-full flex flex-wrap items-center gap-2"
        role="radiogroup"
        aria-label="Report theme"
      >
        <span class="text-xs uppercase tracking-wide text-white/50">Theme</span>
        <button
          v-for="t in REPORT_THEMES"
          :key="t.key"
          type="button"
          role="radio"
          :aria-checked="theme === t.key"
          :class="[
            'px-2 py-1 rounded-md border text-xs flex items-center gap-1.5',
            theme === t.key ? 'bg-white/20 border-white/40 text-white' : 'bg-transparent border-white/10 text-white/70 hover:bg-white/10',
          ]"
          @click="theme = t.key; markDirty()"
        >
          <span class="inline-flex rounded overflow-hidden border border-white/30">
            <span
              class="w-3 h-3"
              :style="{ background: t.accent }"
            />
            <span
              class="w-3 h-3"
              :style="{ background: t.brand }"
            />
          </span>
          {{ t.label }}
        </button>
      </div>
    </div>

    <div
      v-if="!projectId"
      class="rounded-xl p-6 bg-white/5 border border-white/10 text-white/70 text-center"
    >
      Select a project to build custom reports.
    </div>

    <!-- Builder -->
    <div
      v-else
      class="grid grid-cols-1 md:grid-cols-12 gap-4"
    >
      <!-- Block list (left rail) -->
      <aside class="md:col-span-3 rounded-2xl p-3 bg-white/5 border border-white/10 min-h-0">
        <div class="text-xs uppercase tracking-wide text-white/50 mb-2 px-1">
          Blocks
        </div>
        <ul class="space-y-1">
          <li
            v-for="(b, idx) in blocks"
            :key="b.id"
            :class="dragIndex === idx ? 'opacity-50' : ''"
            draggable="true"
            @dragstart="onDragStart(idx, $event)"
            @dragover.prevent
            @drop.prevent="onDrop(idx)"
          >
            <button
              type="button"
              :class="[
                'w-full text-left px-2 py-2 rounded-lg border text-sm flex items-center gap-2',
                selectedBlockId === b.id
                  ? 'bg-white/15 border-white/25 text-white'
                  : 'bg-transparent border-white/5 text-white/80 hover:bg-white/10',
              ]"
              @click="selectedBlockId = b.id"
            >
              <span
                class="cursor-grab text-white/30 shrink-0 select-none"
                title="Drag to reorder"
              >⋮⋮</span>
              <span class="shrink-0">{{ blockIcon(b) }}</span>
              <span class="flex-1 min-w-0 truncate">{{ blockLabel(b) }}</span>
              <span
                v-if="selectedBlockId === b.id"
                class="shrink-0 inline-flex items-center gap-0.5"
              >
                <button
                  type="button"
                  class="px-1 rounded bg-white/10 text-[10px] text-white/70 hover:text-white disabled:opacity-30"
                  :disabled="idx === 0"
                  title="Move up"
                  @click.stop="moveBlock(idx, -1)"
                >↑</button>
                <button
                  type="button"
                  class="px-1 rounded bg-white/10 text-[10px] text-white/70 hover:text-white disabled:opacity-30"
                  :disabled="idx === blocks.length - 1"
                  title="Move down"
                  @click.stop="moveBlock(idx, 1)"
                >↓</button>
              </span>
            </button>
          </li>
        </ul>
        <div class="mt-2 grid grid-cols-2 gap-1.5">
          <button
            v-for="t in BLOCK_TYPES"
            :key="t.type"
            type="button"
            class="px-2 py-1.5 rounded-lg border border-dashed border-white/20 text-white/70 hover:text-white hover:bg-white/10 text-xs"
            @click="addBlock(t.type)"
          >
            + {{ t.label }}
          </button>
        </div>
      </aside>

      <!-- Block editor (main pane) -->
      <div class="md:col-span-9 rounded-2xl p-4 bg-white/5 border border-white/10 min-w-0">
        <div
          v-if="!selectedBlock"
          class="text-white/60 text-sm"
        >
          Add a block on the left, or pick one to edit. Blocks render top to bottom; tables pull live project data when you generate.
        </div>

        <div
          v-else
          class="space-y-4"
        >
          <div class="flex items-center justify-between gap-3 flex-wrap">
            <div class="text-lg text-white font-medium">
              {{ blockIcon(selectedBlock) }} {{ BLOCK_TYPE_LABELS[selectedBlock.type] }}
            </div>
            <button
              type="button"
              class="px-2 py-1 rounded-md bg-red-500/15 border border-red-400/30 text-red-200 hover:bg-red-500/25 text-sm"
              @click="removeSelectedBlock"
            >
              Remove block
            </button>
          </div>

          <!-- Cover -->
          <div
            v-if="selectedBlock.type === 'cover'"
            class="grid grid-cols-1 sm:grid-cols-2 gap-3"
          >
            <input
              v-model="selectedBlock.title"
              type="text"
              placeholder="Cover title"
              class="px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <input
              v-model="selectedBlock.subtitle"
              type="text"
              placeholder="Subtitle (defaults to project name)"
              class="px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <input
              v-model="selectedBlock.byLine"
              type="text"
              placeholder="By line"
              class="px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <div class="flex items-center gap-2">
              <input
                type="file"
                accept="image/*"
                class="text-xs text-white/70"
                @change="onCoverImage"
              >
              <button
                v-if="selectedBlock.imageDataUrl"
                type="button"
                class="px-2 py-1 rounded bg-white/10 border border-white/15 text-xs text-white/80 hover:text-white"
                @click="selectedBlock.imageDataUrl = ''; markDirty()"
              >
                Clear image
              </button>
            </div>
          </div>

          <!-- Heading -->
          <div
            v-else-if="selectedBlock.type === 'heading'"
            class="flex items-center gap-3"
          >
            <input
              v-model="selectedBlock.text"
              type="text"
              placeholder="Heading text"
              class="flex-1 px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <select
              v-model.number="selectedBlock.level"
              class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
              @change="markDirty"
            >
              <option :value="1">
                Heading 1
              </option>
              <option :value="2">
                Heading 2
              </option>
            </select>
          </div>

          <!-- Text -->
          <textarea
            v-else-if="selectedBlock.type === 'text'"
            v-model="selectedBlock.text"
            rows="10"
            placeholder="Narrative text — blank lines separate paragraphs."
            class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
            @input="markDirty"
          />

          <!-- Page break -->
          <div
            v-else-if="selectedBlock.type === 'pageBreak'"
            class="text-white/60 text-sm"
          >
            Forces the next block onto a new page.
          </div>

          <!-- Table of contents -->
          <div
            v-else-if="selectedBlock.type === 'toc'"
            class="text-white/60 text-sm"
          >
            Lists every section with its page number, including each individual report. Merged document pages are counted. Typically placed right after the cover.
          </div>

          <!-- Summary -->
          <div
            v-else-if="selectedBlock.type === 'summary'"
            class="space-y-3"
          >
            <div class="flex items-center gap-3 flex-wrap">
              <select
                v-model="selectedBlock.entity"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="onEntityChange"
              >
                <option
                  v-for="e in COMPOSER_ENTITIES"
                  :key="e"
                  :value="e"
                >
                  {{ ENTITY_LABELS[e] }}
                </option>
              </select>
              <label class="text-white/70 text-sm">grouped by</label>
              <select
                v-model="selectedBlock.groupBy"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="markDirty"
              >
                <option
                  v-for="c in entityColumns(selectedBlock.entity)"
                  :key="c.key"
                  :value="c.key"
                >
                  {{ c.label }}
                </option>
              </select>
            </div>
            <input
              v-model="selectedBlock.title"
              type="text"
              placeholder="Block title (optional)"
              class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
          </div>

          <!-- Documents -->
          <div
            v-else-if="selectedBlock.type === 'documents'"
            class="space-y-3"
          >
            <p class="text-xs text-white/60">
              Lists a Documents-module folder's files at this position; its PDF files are merged into the generated report right here.
            </p>
            <div class="flex items-center gap-3 flex-wrap">
              <select
                v-model="selectedBlock.folderId"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm min-w-[16rem]"
                @focus="loadFolders"
                @change="onFolderPicked"
              >
                <option value="">
                  {{ foldersLoading ? 'Loading folders…' : '— pick a folder —' }}
                </option>
                <option
                  v-for="f in folderOptions"
                  :key="f.id"
                  :value="f.id"
                >
                  {{ f.path }}
                </option>
              </select>
            </div>
            <input
              v-model="selectedBlock.title"
              type="text"
              placeholder="Block title (optional — defaults to 'Documents')"
              class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
          </div>

          <!-- Analytics -->
          <div
            v-else-if="selectedBlock.type === 'analytics'"
            class="space-y-3"
          >
            <p class="text-xs text-white/60">
              Charts drawn from the project's current data when you generate the report. Pick a type for each one, from those that suit its data.
            </p>
            <select
              v-model="selectedBlock.entity"
              aria-label="Analytics for"
              class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
              @change="onEntityChange"
            >
              <option
                v-for="e in ANALYTICS_ENTITIES"
                :key="e"
                :value="e"
              >
                {{ ENTITY_LABELS[e] }}
              </option>
            </select>
            <input
              v-model="selectedBlock.title"
              type="text"
              :placeholder="`Block title (optional — defaults to '${ENTITY_LABELS[String(selectedBlock.entity)]} Analytics')`"
              class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <div>
              <div class="text-white/70 text-sm mb-1.5">
                Charts
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <div
                  v-for="c in ANALYTICS_CHARTS[selectedBlock.entity as AnalyticsEntity]"
                  :key="c.key"
                  class="flex items-center justify-between gap-2 min-h-[2rem] pr-2"
                >
                  <label class="inline-flex items-center gap-2 min-w-0 text-sm text-white/85 cursor-pointer">
                    <input
                      v-model="selectedBlock.charts"
                      type="checkbox"
                      :value="c.key"
                      class="accent-emerald-400 shrink-0"
                      @change="markDirty"
                    >
                    <span>{{ c.label }}</span>
                  </label>
                  <select
                    v-if="selectedBlock.charts?.includes(c.key)"
                    :value="chartType(c, selectedBlock.chartTypes?.[c.key])"
                    :aria-label="`Chart type for ${c.label}`"
                    class="shrink-0 w-36 px-2 py-1 rounded-md bg-white/10 border border-white/15 text-white/90 text-xs"
                    @change="setChartType(c.key, ($event.target as HTMLSelectElement).value)"
                  >
                    <option
                      v-for="t in c.types"
                      :key="t"
                      :value="t"
                    >
                      {{ CHART_TYPE_LABELS[t] }}
                    </option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <!-- Individual reports -->
          <div
            v-else-if="selectedBlock.type === 'records'"
            class="space-y-3"
          >
            <p class="text-xs text-white/60">
              Adds the individual report of each item you pick, starting on its own page.
            </p>
            <div class="flex items-center gap-3 flex-wrap">
              <select
                v-model="selectedBlock.entity"
                aria-label="Individual reports for"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="onEntityChange"
              >
                <option
                  v-for="e in RECORD_ENTITIES"
                  :key="e"
                  :value="e"
                >
                  {{ ENTITY_LABELS[e] }}
                </option>
              </select>
              <label
                v-if="HAS_PHOTO_LIMIT[selectedBlock.entity as RecordEntity]"
                class="inline-flex items-center gap-2 text-white/70 text-sm"
              >
                Photos per report, at most
                <input
                  v-model.number="selectedBlock.photoLimit"
                  type="number"
                  min="0"
                  max="60"
                  class="w-20 px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
                  @input="markDirty"
                >
              </label>
            </div>
            <input
              v-model="selectedBlock.title"
              type="text"
              :placeholder="`Block title (optional — defaults to '${RECORD_TITLES[selectedBlock.entity as RecordEntity]}')`"
              class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <RecordPicker
              :key="selectedBlock.id"
              :entity="(selectedBlock.entity as RecordEntity)"
              :project-id="projectId"
              :model-value="selectedBlock.recordIds || []"
              @update:model-value="selectedBlock.recordIds = $event; markDirty()"
            />
            <div>
              <div class="text-white/70 text-sm mb-1.5">
                Include in each report
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <label
                  v-for="s in RECORD_SECTIONS[selectedBlock.entity as RecordEntity]"
                  :key="s.key"
                  class="inline-flex items-center gap-2 text-sm text-white/85 cursor-pointer"
                >
                  <input
                    v-model="selectedBlock.sections![s.key]"
                    type="checkbox"
                    class="accent-emerald-400"
                    @change="markDirty"
                  >
                  <span>{{ s.label }}</span>
                </label>
              </div>
            </div>
          </div>

          <!-- Table -->
          <div
            v-else-if="selectedBlock.type === 'table'"
            class="space-y-3"
          >
            <div class="flex items-center gap-3 flex-wrap">
              <select
                v-model="selectedBlock.entity"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="onEntityChange"
              >
                <option
                  v-for="e in COMPOSER_ENTITIES"
                  :key="e"
                  :value="e"
                >
                  {{ ENTITY_LABELS[e] }}
                </option>
              </select>
              <label class="text-white/70 text-sm">sort by</label>
              <select
                v-model="selectedBlock.sortBy"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="markDirty"
              >
                <option value="">
                  — default order —
                </option>
                <option
                  v-for="c in entityColumns(selectedBlock.entity)"
                  :key="c.key"
                  :value="c.key"
                >
                  {{ c.label }}
                </option>
              </select>
              <select
                v-model="selectedBlock.sortDir"
                class="px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white/90 text-sm"
                @change="markDirty"
              >
                <option value="asc">
                  ↑ asc
                </option>
                <option value="desc">
                  ↓ desc
                </option>
              </select>
              <label class="text-white/70 text-sm">limit</label>
              <input
                v-model.number="selectedBlock.limit"
                type="number"
                min="0"
                placeholder="all"
                class="w-20 px-2 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
                @input="markDirty"
              >
            </div>
            <input
              v-model="selectedBlock.title"
              type="text"
              placeholder="Block title (optional — defaults to the module name)"
              class="w-full px-3 py-2 rounded-md bg-white/10 border border-white/15 text-white text-sm"
              @input="markDirty"
            >
            <div>
              <div class="text-white/70 text-sm mb-1.5">
                Columns <span class="text-white/40">(none checked = the default set)</span>
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                <label
                  v-for="c in entityColumns(selectedBlock.entity)"
                  :key="c.key"
                  class="inline-flex items-center gap-2 text-sm text-white/85 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    :checked="(selectedBlock.columns || []).includes(c.key)"
                    class="accent-emerald-400"
                    @change="toggleTableColumn(c.key, ($event.target as HTMLInputElement).checked)"
                  >
                  <span>{{ c.label }}</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import BreadCrumbs from '../../components/BreadCrumbs.vue'
import { useProjectStore } from '../../stores/project'
import { useUiStore } from '../../stores/ui'
import http from '../../utils/http'
import { ENTITY_COLUMNS, ENTITY_LABELS } from '../../reports/data/columns'
import { ANALYTICS_CHARTS, ANALYTICS_ENTITIES, CHART_TYPE_LABELS, chartType, defaultCharts, type AnalyticsEntity } from '../../reports/data/analytics'
import { REPORT_THEMES } from '../../reports/core/themes'
import { defaultRecordSections, HAS_PHOTO_LIMIT, RECORD_ENTITIES, RECORD_SECTIONS, RECORD_TITLES, type RecordEntity } from '../../reports/definitions/records'
import RecordPicker from '../../components/reports/RecordPicker.vue'
import { folderChoices } from '../../utils/docFolders'
import { COMPOSER_ENTITIES, type ComposerEntity } from '../../reports/data/fetchRows'
import {
  generateCompositePdf,
  generateCompositeXlsx,
  newBlockId,
  type ComposerBlock,
  type CompositeDefinition,
} from '../../reports/definitions/composite'
import {
  createReportDefinition,
  deleteReportDefinition,
  listReportDefinitions,
  updateReportDefinition,
  type ReportDefinitionRecord,
} from '../../reports/data/reportDefinitions'

const projectStore = useProjectStore()
const ui = useUiStore()

const projectId = computed(() => String(projectStore.currentProjectId || ''))

const saved = ref<ReportDefinitionRecord[]>([])
const selectedSavedId = ref('')
const name = ref('')
const orientation = ref<'portrait' | 'landscape'>('portrait')
const theme = ref(REPORT_THEMES[0].key)
const progress = ref('')
const blocks = ref<ComposerBlock[]>([])
const selectedBlockId = ref<string | null>(null)
const dirty = ref(false)
const working = ref(false)

const BLOCK_TYPE_LABELS: Record<ComposerBlock['type'], string> = {
  cover: 'Cover page',
  heading: 'Heading',
  text: 'Text',
  pageBreak: 'Page break',
  summary: 'Summary',
  table: 'Table',
  documents: 'Documents',
  toc: 'Table of contents',
  analytics: 'Analytics',
  records: 'Individual reports',
}
const BLOCK_TYPES: Array<{ type: ComposerBlock['type']; label: string }> = [
  { type: 'cover', label: 'Cover' },
  { type: 'toc', label: 'Contents' },
  { type: 'heading', label: 'Heading' },
  { type: 'text', label: 'Text' },
  { type: 'table', label: 'Table' },
  { type: 'summary', label: 'Summary' },
  { type: 'analytics', label: 'Analytics' },
  { type: 'records', label: 'Individual reports' },
  { type: 'documents', label: 'Documents' },
  { type: 'pageBreak', label: 'Page break' },
]

const selectedBlock = computed(() => blocks.value.find((b) => b.id === selectedBlockId.value) || null)
const tableBlockCount = computed(() => blocks.value.filter((b) => b.type === 'table' && b.entity).length)

function markDirty() { dirty.value = true }
function entityColumns(entity?: string) { return ENTITY_COLUMNS[String(entity || '')] || [] }

function blockIcon(b: ComposerBlock): string {
  return { cover: '🖼️', heading: '🔤', text: '📝', pageBreak: '↡', summary: '∑', table: '📊', documents: '📁', toc: '🗂️', analytics: '📈', records: '📑' }[b.type] || '▫'
}
function blockLabel(b: ComposerBlock): string {
  if (b.type === 'table') return b.title || `Table — ${ENTITY_LABELS[String(b.entity)] || b.entity || '?'}`
  if (b.type === 'summary') return b.title || `Summary — ${ENTITY_LABELS[String(b.entity)] || b.entity || '?'}`
  if (b.type === 'heading') return b.text || 'Heading'
  if (b.type === 'text') return (b.text || 'Text').slice(0, 40) || 'Text'
  if (b.type === 'cover') return b.title || 'Cover page'
  if (b.type === 'documents') return b.title || (b.folderPath ? `Documents — ${b.folderPath}` : 'Documents')
  if (b.type === 'toc') return 'Table of Contents'
  if (b.type === 'analytics') return b.title || `${ENTITY_LABELS[String(b.entity)]} Analytics`
  if (b.type === 'records') return `${b.title || RECORD_TITLES[b.entity as RecordEntity]} (${b.recordIds?.length || 0})`
  return 'Page break'
}

function addBlock(type: ComposerBlock['type']) {
  const base: ComposerBlock = { id: newBlockId(), type }
  if (type === 'cover') Object.assign(base, { title: name.value || '', subtitle: '', byLine: '', imageDataUrl: '' })
  if (type === 'heading') Object.assign(base, { text: '', level: 1 })
  if (type === 'text') Object.assign(base, { text: '' })
  if (type === 'table') Object.assign(base, { entity: 'issues' as ComposerEntity, columns: [], sortBy: '', sortDir: 'asc', limit: 0, title: '' })
  if (type === 'summary') Object.assign(base, { entity: 'issues' as ComposerEntity, groupBy: 'status', title: '' })
  if (type === 'analytics') Object.assign(base, { entity: 'issues', charts: defaultCharts('issues'), title: '' })
  if (type === 'records') Object.assign(base, { entity: 'equipment', recordIds: [], sections: defaultRecordSections('equipment'), photoLimit: 6, title: '' })
  if (type === 'documents') Object.assign(base, { folderId: '', folderPath: '', title: '' })
  blocks.value.push(base)
  selectedBlockId.value = base.id
  markDirty()
  if (type === 'documents') loadFolders()
}

// Documents-module folders for documents blocks (loaded lazily, once).
const folderOptions = ref<Array<{ id: string; path: string }>>([])
const foldersLoading = ref(false)
async function loadFolders() {
  if (folderOptions.value.length || foldersLoading.value || !projectId.value) return
  foldersLoading.value = true
  try {
    const { data } = await http.get(`/api/projects/${projectId.value}/docs/folders/tree`)
    folderOptions.value = folderChoices(data)
  } catch (e) {
    ui.showError('Failed to load the Documents folders')
  } finally {
    foldersLoading.value = false
  }
}
function onFolderPicked() {
  const b = selectedBlock.value
  if (!b || b.type !== 'documents') return
  const picked = folderOptions.value.find((f) => f.id === b.folderId)
  b.folderPath = picked?.path || ''
  markDirty()
}

function removeSelectedBlock() {
  const idx = blocks.value.findIndex((b) => b.id === selectedBlockId.value)
  if (idx < 0) return
  blocks.value.splice(idx, 1)
  selectedBlockId.value = blocks.value[Math.min(idx, blocks.value.length - 1)]?.id || null
  markDirty()
}

function moveBlock(idx: number, dir: number) {
  const next = idx + dir
  if (next < 0 || next >= blocks.value.length) return
  const [row] = blocks.value.splice(idx, 1)
  blocks.value.splice(next, 0, row)
  markDirty()
}

const dragIndex = ref<number | null>(null)
function onDragStart(idx: number, e: DragEvent) {
  dragIndex.value = idx
  try { e.dataTransfer?.setData('text/plain', String(idx)) } catch (err) { /* ignore */ }
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDrop(idx: number) {
  const from = dragIndex.value
  dragIndex.value = null
  if (from === null || from === idx) return
  const [row] = blocks.value.splice(from, 1)
  blocks.value.splice(idx, 0, row)
  markDirty()
}

function setChartType(key: string, type: string) {
  const b = selectedBlock.value
  if (!b) return
  b.chartTypes = { ...b.chartTypes, [key]: type }
  markDirty()
}

function onEntityChange() {
  const b = selectedBlock.value
  if (!b) return
  if (b.type === 'table') { b.columns = []; b.sortBy = '' }
  if (b.type === 'analytics') { b.charts = defaultCharts(b.entity as AnalyticsEntity); b.chartTypes = {} }
  if (b.type === 'records') { b.recordIds = []; b.sections = defaultRecordSections(b.entity as RecordEntity) }
  if (b.type === 'summary') {
    const defs = entityColumns(b.entity)
    if (!defs.some((d) => d.key === b.groupBy)) b.groupBy = defs.find((d) => d.key === 'status')?.key || defs[0]?.key || ''
  }
  markDirty()
}

function toggleTableColumn(key: string, checked: boolean) {
  const b = selectedBlock.value
  if (!b || b.type !== 'table') return
  const defs = entityColumns(b.entity)
  const current = new Set(b.columns || [])
  if (checked) current.add(key)
  else current.delete(key)
  // Keep catalog order.
  b.columns = defs.filter((d) => current.has(d.key)).map((d) => d.key)
  markDirty()
}

async function onCoverImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input?.files?.[0]
  const b = selectedBlock.value
  if (!file || !b || b.type !== 'cover') return
  if (file.size > 800 * 1024) { ui.showError('Cover image must be under 800 KB'); return }
  try {
    b.imageDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('read failed'))
      reader.readAsDataURL(file)
    })
    markDirty()
  } catch (err) { ui.showError('Failed to read the image') }
  try { input.value = '' } catch (err) { /* ignore */ }
}

// --- Saved reports ---------------------------------------------------------

function currentDefinition(): CompositeDefinition {
  return { blocks: JSON.parse(JSON.stringify(blocks.value)), orientation: orientation.value, theme: theme.value }
}

async function loadSaved() {
  if (!projectId.value) { saved.value = []; return }
  try {
    saved.value = await listReportDefinitions(projectId.value, 'composite')
  } catch (e) {
    saved.value = []
  }
}

function newReport() {
  selectedSavedId.value = ''
  name.value = ''
  orientation.value = 'portrait'
  theme.value = REPORT_THEMES[0].key
  blocks.value = []
  selectedBlockId.value = null
  dirty.value = false
}

function onPickSaved() {
  if (!selectedSavedId.value) { newReport(); return }
  const rec = saved.value.find((r) => String(r._id) === selectedSavedId.value)
  if (!rec) return
  name.value = rec.name
  const def = (rec.definition || {}) as CompositeDefinition
  theme.value = REPORT_THEMES.find((t) => t.key === def.theme)?.key || REPORT_THEMES[0].key
  orientation.value = def.orientation === 'landscape' ? 'landscape' : 'portrait'
  blocks.value = Array.isArray(def.blocks)
    ? JSON.parse(JSON.stringify(def.blocks)).map((b: any) => ({ ...b, id: b.id || newBlockId() }))
    : []
  selectedBlockId.value = blocks.value[0]?.id || null
  dirty.value = false
}

async function saveReport() {
  const trimmed = name.value.trim()
  if (!trimmed) { ui.showError('Name the report first'); return }
  if (!blocks.value.length) { ui.showError('Add at least one block'); return }
  working.value = true
  try {
    if (selectedSavedId.value) {
      const updated = await updateReportDefinition(projectId.value, selectedSavedId.value, {
        name: trimmed,
        definition: currentDefinition(),
      })
      saved.value = saved.value.map((r) => (String(r._id) === selectedSavedId.value ? updated : r))
    } else {
      const created = await createReportDefinition(projectId.value, {
        entity: 'composite',
        name: trimmed,
        definition: currentDefinition(),
      })
      saved.value = [created, ...saved.value]
      selectedSavedId.value = String(created._id)
    }
    dirty.value = false
    ui.showSuccess('Report saved for the project team')
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to save report')
  } finally {
    working.value = false
  }
}

async function deleteReport() {
  if (!selectedSavedId.value) return
  if (!confirm('Delete this saved report for the whole project team?')) return
  working.value = true
  try {
    await deleteReportDefinition(projectId.value, selectedSavedId.value)
    saved.value = saved.value.filter((r) => String(r._id) !== selectedSavedId.value)
    newReport()
    ui.showSuccess('Saved report deleted')
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to delete report')
  } finally {
    working.value = false
  }
}

// --- Generation ------------------------------------------------------------

async function generatePdf() {
  if (!blocks.value.length) return
  working.value = true
  try {
    await generateCompositePdf({
      project: projectStore.currentProject || {},
      projectId: projectId.value,
      name: name.value.trim() || 'Custom Report',
      definition: currentDefinition(),
      onProgress: (n, total) => { progress.value = `Adding report ${n} of ${total}…` },
    })
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to generate the report')
  } finally {
    progress.value = ''
    working.value = false
  }
}

async function exportXlsx() {
  working.value = true
  try {
    const sheets = await generateCompositeXlsx({
      project: projectStore.currentProject || {},
      projectId: projectId.value,
      name: name.value.trim() || 'Custom Report',
      definition: currentDefinition(),
    })
    if (!sheets) ui.showInfo('Add a table block first')
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to export')
  } finally {
    working.value = false
  }
}

onMounted(loadSaved)
watch(projectId, () => { folderOptions.value = []; newReport(); loadSaved() })
</script>
