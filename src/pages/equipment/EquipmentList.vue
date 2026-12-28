<template>
  <section
    ref="pageSection"
    class="space-y-6 relative overflow-x-hidden"
  >
    <!-- header with breadcrumbs -->
    <div>
      <BreadCrumbs
        :items="[
          { text: 'Dashboard', to: '/' },
          { text: 'Equipment', to: '/equipment' }
        ]"
        title="Equipment"
      >
        <template #middle>
          <SearchPill
            v-model="search"
            placeholder="Search by tag, title or type"
          />
        </template>
      </BreadCrumbs>
    </div>

    <!-- toolbar -->
    <div class="rounded-2xl p-3 bg-white/6 backdrop-blur-xl border border-white/10 flex flex-wrap items-center justify-between gap-3 gap-y-2 w-full max-w-full min-w-0 relative z-30">
      <!-- Left group: add + primary filters -->
      <div class="flex items-center gap-3 min-w-0 flex-wrap">
        <div class="relative inline-block group shrink-0">
          <button
            :disabled="!projectStore.currentProjectId"
            aria-label="Add equipment"
            :title="projectStore.currentProjectId ? 'Add equipment' : 'Select a project'"
            class="w-10 h-10 flex items-center justify-center rounded-full bg-white/6 hover:bg-white/10 text-white border border-white/10 disabled:opacity-40"
            @click="openCreate()"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="w-5 h-5"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fill-rule="evenodd"
                d="M10 5a1 1 0 011 1v3h3a1 1 0 110 2h-3v3a1 1 0 11-2 0v-3H6a1 1 0 110-2h3V6a1 1 0 011-1z"
                clip-rule="evenodd"
              />
            </svg>
          </button>
          <div
            role="tooltip"
            class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
          >
            {{ projectStore.currentProjectId ? 'Add equipment' : 'Select a project to add equipment' }}
          </div>
        </div>

        <div class="flex items-center gap-2">
          <label class="text-white/70 text-sm">Type</label>
          <div
            ref="typeMenuRef"
            class="relative"
          >
            <button
              :aria-expanded="showTypeMenu ? 'true' : 'false'"
              class="px-3 py-1.5 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10 inline-flex items-center gap-2 min-w-[9rem] justify-between"
              @click="toggleTypeMenu"
            >
              <span class="flex items-center gap-2">
                <span>{{ typeFilter || 'All' }}</span>
                <span class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80">{{ typeCount(typeFilter || 'All') }}</span>
              </span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                class="w-3 h-3 ml-1"
              ><path
                d="M6 9l6 6 6-6"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              /></svg>
            </button>
            <div
              v-if="showTypeMenu"
              class="absolute left-0 mt-2 w-44 rounded-xl bg-slate-950 border border-white/10 shadow-lg ring-1 ring-white/10 z-50"
              role="menu"
            >
              <div class="py-1">
                <button
                  v-for="opt in typeOptions"
                  :key="opt.name"
                  role="menuitem"
                  :class="['w-full px-3 py-2 text-left inline-flex items-center justify-between gap-2', (typeFilter || 'All') === opt.name ? 'bg-white/10 text-white' : 'text-white/90 hover:bg-white/10']"
                  @click="typeFilter = (opt.name === 'All' ? '' : opt.name); closeTypeMenu()"
                >
                  <span>{{ opt.name }}</span>
                  <span class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80">{{ opt.count }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <label class="text-white/70 text-sm">Status</label>
          <div
            ref="statusMenuRef"
            class="relative"
          >
            <button
              :aria-expanded="showStatusMenu ? 'true' : 'false'"
              class="px-3 py-1.5 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10 inline-flex items-center gap-2 min-w-[9rem] justify-between"
              @click="toggleStatusMenu"
            >
              <span class="flex items-center gap-2">
                <span>{{ statusFilter || 'All' }}</span>
                <span :class="statusBadgeClassEquipment(statusFilter || 'All') + ' text-xs px-2 py-0.5 rounded-full'">{{ statusCount(statusFilter || 'All') }}</span>
              </span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                class="w-3 h-3 ml-1"
              ><path
                d="M6 9l6 6 6-6"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              /></svg>
            </button>
            <div
              v-if="showStatusMenu"
              class="absolute right-0 mt-2 w-44 rounded-xl bg-slate-950 border border-white/10 shadow-lg ring-1 ring-white/10 z-50"
              role="menu"
            >
              <div class="py-1">
                <button
                  v-for="opt in statusOptions"
                  :key="opt.name"
                  role="menuitem"
                  :class="['w-full px-3 py-2 text-left inline-flex items-center justify-between gap-2', (statusFilter || 'All') === opt.name ? 'bg-white/10 text-white' : 'text-white/90 hover:bg-white/10']"
                  @click="statusFilter = (opt.name === 'All' ? '' : opt.name); closeStatusMenu()"
                >
                  <span class="inline-flex items-center gap-2">
                    <span
                      class="inline-block w-2.5 h-2.5 rounded-full"
                      :class="statusDotClassEquipment(opt.name)"
                    />
                    <span>{{ opt.name }}</span>
                  </span>
                  <span :class="statusBadgeClassEquipment(opt.name) + ' text-xs px-2 py-0.5 rounded-full'">{{ opt.count }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Right group: utilities + secondary filters -->
      <div class="flex items-center gap-2 flex-wrap justify-end">
        <div class="flex items-center gap-2">
          <label class="text-white/70 text-sm">Has</label>
          <button
            type="button"
            class="px-3 py-1.5 rounded-lg border text-sm"
            :class="onlyWithChecklists ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-100 hover:bg-emerald-500/30' : 'bg-white/6 hover:bg-white/10 border-white/10 text-white'"
            @click="toggleOnlyWithChecklists"
          >
            <span class="inline-flex items-center gap-2">
              <span>Checklists</span>
              <span
                v-if="checklistsTotalCount > 0"
                class="text-[11px] px-2 py-0.5 rounded-full bg-white/10 border border-white/10 text-white/90"
              >{{ checklistsTotalCount }}</span>
            </span>
          </button>
          <div class="relative inline-block group shrink-0">
            <button
              type="button"
              :disabled="!currentProjectRole"
              aria-label="Toggle My Equipment/Checklists"
              :title="currentProjectRole ? 'My Equipment/Checklists' : 'No project role found'"
              :aria-pressed="myChecklistsOnly ? 'true' : 'false'"
              :class="[
                'w-10 h-10 flex items-center justify-center rounded-full border disabled:opacity-40',
                myChecklistsOnly ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-100 hover:bg-indigo-500/30' : 'bg-white/6 hover:bg-white/10 border-white/10 text-white'
              ]"
              @click="toggleMyChecklists"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                class="w-5 h-5"
                aria-hidden="true"
              >
                <path
                  d="M20 21a8 8 0 10-16 0"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
                <path
                  d="M12 11a4 4 0 100-8 4 4 0 000 8z"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
            <div
              role="tooltip"
              class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
            >
              My Equipment/Checklists
            </div>
          </div>
          <div
            v-if="onlyWithChecklists"
            class="flex items-center gap-2"
          >
            <label class="text-white/60 text-sm">Checklist system</label>
            <div
              ref="checklistSystemMenuRef"
              class="relative"
            >
              <button
                :aria-expanded="showChecklistSystemMenu ? 'true' : 'false'"
                class="px-3 py-1.5 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10 inline-flex items-center gap-2 min-w-[9rem] justify-between"
                @click="toggleChecklistSystemMenu"
              >
                <span>{{ checklistSystemFilterLabel }}</span>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-3 h-3 ml-1"
                ><path
                  d="M6 9l6 6 6-6"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                /></svg>
              </button>
              <div
                v-if="showChecklistSystemMenu"
                class="absolute left-0 mt-2 w-44 rounded-xl bg-slate-950 border border-white/10 shadow-lg ring-1 ring-white/10 z-50"
                role="menu"
              >
                <div class="py-1">
                  <button
                    role="menuitem"
                    :class="['w-full px-3 py-2 text-left inline-flex items-center justify-between gap-2', !checklistSystemFilter ? 'bg-white/10 text-white' : 'text-white/90 hover:bg-white/10']"
                    @click="setChecklistSystemFilter('')"
                  >
                    <span>Any</span>
                  </button>
                  <button
                    v-for="opt in checklistSystemOptions"
                    :key="opt.value"
                    role="menuitem"
                    :class="['w-full px-3 py-2 text-left inline-flex items-center justify-between gap-2', checklistSystemFilterKey === normalizeKey(opt.value) ? 'bg-white/10 text-white' : 'text-white/90 hover:bg-white/10']"
                    @click="setChecklistSystemFilter(opt.value)"
                  >
                    <span class="inline-flex items-center justify-between gap-2 w-full">
                      <span>{{ opt.text }}</span>
                      <span
                        v-if="checklistSystemCountFor(opt.value) > 0"
                        class="text-[11px] px-2 py-0.5 rounded-full bg-white/10 border border-white/10 text-white/90 shrink-0"
                      >{{ checklistSystemCountFor(opt.value) }}</span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          class="px-3 py-1.5 rounded-lg border text-sm"
          :class="onlyWithFpt ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-100 hover:bg-indigo-500/30' : 'bg-white/6 hover:bg-white/10 border-white/10 text-white'"
          @click="toggleOnlyWithFpt"
        >
          <span class="inline-flex items-center gap-2">
            <span>FPT</span>
            <span
              v-if="fptTotalCount > 0"
              class="text-[11px] px-2 py-0.5 rounded-full bg-white/10 border border-white/10 text-white/90"
            >{{ fptTotalCount }}</span>
          </span>
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-lg border text-sm"
          :class="onlyWithIssues ? 'bg-amber-500/20 border-amber-400/60 text-amber-100 hover:bg-amber-500/30' : 'bg-white/6 hover:bg-white/10 border-white/10 text-white'"
          @click="toggleOnlyWithIssues"
        >
          <span class="inline-flex items-center gap-2">
            <span>Issues</span>
            <span
              v-if="issuesTotalCount > 0"
              class="text-[11px] px-2 py-0.5 rounded-full bg-white/10 border border-white/10 text-white/90"
            >{{ issuesTotalCount }}</span>
          </span>
        </button>

        <div class="relative inline-block group shrink-0">
          <button
            :disabled="!projectStore.currentProjectId"
            aria-label="Toggle analytics"
            :title="projectStore.currentProjectId ? 'Toggle analytics' : 'Select a project'"
            :class="[
              'w-10 h-10 flex items-center justify-center rounded-full text-white border disabled:opacity-40',
              showAnalytics ? 'bg-white/15 border-white/20 hover:bg-white/20' : 'bg-transparent border-white/10 hover:bg-white/10'
            ]"
            @click="toggleAnalytics"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              class="w-5 h-5"
            >
              <path
                d="M4 19V5"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M8 19v-6"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M12 19V9"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M16 19v-3"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M20 19V7"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <div
            role="tooltip"
            class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
          >
            {{ showAnalytics ? 'Hide analytics' : 'Show analytics' }}
          </div>
        </div>

        <div class="relative inline-block group shrink-0">
          <button
            :disabled="!canAutoTagEquipmentPage"
            aria-label="Auto-tag this page"
            :title="canAutoTagEquipmentPage ? 'Auto-tag this page' : 'Auto-tagging requires AI + a selected project'"
            class="w-10 h-10 flex items-center justify-center rounded-full bg-white/6 hover:bg-white/10 text-white border border-white/10 disabled:opacity-40"
            @click="showAutoTagModal = true"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              class="w-5 h-5"
            >
              <path
                d="M4 7h9a3 3 0 0 1 0 6H9a3 3 0 1 0 0 6h11"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <div
            role="tooltip"
            class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
          >
            Auto-tag this page
          </div>
        </div>

        <div class="relative inline-block group shrink-0">
          <button
            :disabled="!resolvedProjectId"
            type="button"
            aria-label="More tools"
            :title="resolvedProjectId ? 'More tools' : 'Select a project'"
            :class="[
              'w-10 h-10 flex items-center justify-center rounded-full text-white border disabled:opacity-40 relative',
              (showAdvancedFilters || showFiltersModal) ? 'bg-white/15 border-white/20 hover:bg-white/20' : 'bg-transparent border-white/10 hover:bg-white/10'
            ]"
            @click="openFilters"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              class="w-5 h-5"
              aria-hidden="true"
            >
              <path
                d="M6 12h.01M12 12h.01M18 12h.01"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span
              :class="[
                'absolute -top-1 -right-1 w-5 h-5 rounded-full bg-white/15 border border-white/20 text-white/80 text-[11px] inline-flex items-center justify-center',
                advancedFiltersActiveCount > 0 ? '' : 'invisible'
              ]"
            >{{ advancedFiltersActiveCount }}</span>
          </button>
          <div
            role="tooltip"
            class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
          >
            More tools
          </div>
        </div>
      </div>

      <!-- Advanced filters (md+). For mobile, use the modal. -->
      <div
        v-if="showAdvancedFilters"
        class="w-full hidden md:block mt-3 pt-3 border-t border-white/10"
      >
        <div class="space-y-3">
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div class="flex flex-col gap-1">
              <label class="text-white/70 text-sm">Location</label>
              <input
                v-model="locationFilter"
                type="text"
                placeholder="space tag or name"
                class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 focus:bg-white/15 text-white text-sm border border-white/15 placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/30"
              >
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-white/70 text-sm">System</label>
              <div
                ref="systemMenuRef"
                class="relative"
              >
                <button
                  :aria-expanded="showSystemMenu ? 'true' : 'false'"
                  class="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10 inline-flex items-center gap-2 w-full justify-between"
                  @click="toggleSystemMenu"
                >
                  <span class="flex items-center gap-2 min-w-0">
                    <span class="truncate">{{ systemFilterLabel }}</span>
                    <span class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80 shrink-0">{{ systemCount(systemFilter || 'All') }}</span>
                  </span>
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    class="w-3 h-3 ml-1 shrink-0"
                  ><path
                    d="M6 9l6 6 6-6"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  /></svg>
                </button>
                <div
                  v-if="showSystemMenu"
                  class="absolute left-0 mt-2 w-56 rounded-xl bg-slate-950 border border-white/10 shadow-lg ring-1 ring-white/10 z-50"
                  role="menu"
                >
                  <div class="py-1">
                    <button
                      v-for="opt in systemOptions"
                      :key="opt.value || opt.name"
                      role="menuitem"
                      :class="['w-full px-3 py-2 text-left inline-flex items-center justify-between gap-2', systemFilterKey === (opt.name === 'All' ? 'All' : String(opt.value).toLowerCase()) ? 'bg-white/10 text-white' : 'text-white/90 hover:bg-white/10']"
                      @click="systemFilter = (opt.name === 'All' ? '' : String(opt.value || '')); closeSystemMenu()"
                    >
                      <span>{{ opt.name }}</span>
                      <span class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80">{{ opt.count }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-white/70 text-sm">Tags</label>
              <input
                v-model="tagsFilter"
                type="text"
                placeholder="comma-separated"
                class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 focus:bg-white/15 text-white text-sm border border-white/15 placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/30"
              >
            </div>
          </div>
        </div>
  
        <div class="mt-3 flex items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <div class="relative inline-block group shrink-0">
              <button
                :disabled="!projectStore.currentProjectId"
                aria-label="Upload equipment"
                :title="projectStore.currentProjectId ? 'Upload equipment from XLSX' : 'Select a project'"
                class="px-3 h-10 flex items-center justify-center rounded-full bg-white/6 hover:bg-white/10 text-white border border-white/10 disabled:opacity-40 gap-2"
                @click="showUploadDialog = true"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                ><path
                  d="M12 3v12"
                  stroke-width="1.5"
                  stroke-linecap="round"
                /><path
                  d="M7 8l5-5 5 5"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                /><rect
                  x="4"
                  y="15"
                  width="16"
                  height="6"
                  rx="1.5"
                  stroke-width="1.5"
                /></svg>
                <span class="text-sm">Upload</span>
              </button>
              <div
                role="tooltip"
                class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
              >
                Upload equipment from XLSX
              </div>
            </div>
            <div class="relative inline-block group shrink-0">
              <button
                :disabled="!projectStore.currentProjectId"
                aria-label="Download equipment"
                :title="projectStore.currentProjectId ? 'Download filtered equipment as XLSX (editable)' : 'Select a project'"
                class="px-3 h-10 flex items-center justify-center rounded-full bg-white/6 hover:bg-white/10 text-white border border-white/10 disabled:opacity-40 gap-2"
                @click="downloadEquipmentList()"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                ><path
                  d="M12 3v12"
                  stroke-width="1.5"
                  stroke-linecap="round"
                /><path
                  d="M7 10l5 5 5-5"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                /><rect
                  x="4"
                  y="17"
                  width="16"
                  height="4"
                  rx="1.5"
                  stroke-width="1.5"
                /></svg>
                <span class="text-sm">Download</span>
              </button>
              <div
                role="tooltip"
                class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
              >
                Download editable XLSX
              </div>
            </div>
            <ListReportMenu
              entity="equipment"
              :column-defs="EQUIPMENT_COLUMNS"
              :title="equipmentReportTitle"
              :file-base="[projectNameForReport, 'equipment-list']"
              :project-id="projectStore.currentProjectId || ''"
              :project="projectStore.currentProject"
              :fetch-rows="fetchAllFilteredEquipment"
              :ctx="equipmentReportCtx"
            />
            <button
              type="button"
              class="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10"
              @click="clearAdvancedFilters"
            >
              Clear advanced filters
            </button>
          </div>
          <div class="text-xs text-white/50">
            Advanced filters show on desktop; mobile uses the Filters panel.
          </div>
        </div>
      </div>
    </div>

    <!-- Mobile Filters Modal -->
    <Modal v-model="showFiltersModal">
      <template #header>
        <h3 class="text-lg font-semibold">
          Filters
        </h3>
      </template>
      <div class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="flex flex-col gap-1">
            <label class="text-white/70 text-sm">Location</label>
            <input
              v-model="locationFilter"
              type="text"
              placeholder="space tag or name"
              class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 focus:bg-white/15 text-white text-sm border border-white/15 placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/30"
            >
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-white/70 text-sm">Tags</label>
            <input
              v-model="tagsFilter"
              type="text"
              placeholder="comma-separated"
              class="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 focus:bg-white/15 text-white text-sm border border-white/15 placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-white/30"
            >
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-white/70 text-sm">System</label>
            <select
              v-model="systemFilter"
              class="px-3 py-2 rounded-lg bg-white/6 hover:bg-white/10 text-white text-sm border border-white/10"
            >
              <option value="">
                All ({{ systemCount('All') }})
              </option>
              <option
                v-for="opt in systemOptions.filter(o => o.name !== 'All')"
                :key="opt.value || opt.name"
                :value="String(opt.value || '')"
              >
                {{ opt.name }} ({{ opt.count }})
              </option>
            </select>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="flex items-center justify-between gap-2 w-full">
          <button
            type="button"
            class="px-4 py-2 rounded-lg bg-white/6 hover:bg-white/10 text-white"
            @click="clearAdvancedFilters"
          >
            Clear
          </button>
          <button
            type="button"
            class="px-4 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-white border border-white/20"
            @click="showFiltersModal = false"
          >
            Done
          </button>
        </div>
      </template>
    </Modal>

    <!-- analytics -->
    <div
      v-if="showAnalytics"
      class="rounded-2xl p-4 md:p-6 bg-white/5 border border-white/10"
    >
      <div class="flex items-center justify-between mb-4">
        <div class="text-white font-semibold">
          Analytics
        </div>
        <button
          class="px-2 py-1 rounded-md bg-white/10 border border-white/20 hover:bg-white/15 text-sm"
          @click="showAnalytics = false"
        >
          Hide
        </button>
      </div>
      <EquipmentListCharts
        :analytics="equipmentAnalytics"
        :loading="analyticsLoading"
      />
    </div>

    <!-- list -->
    <div class="rounded-2xl p-4 bg-white/6 backdrop-blur-xl overflow-x-auto min-w-0">
      <div class="flex items-center justify-between gap-3 gap-y-2 flex-wrap px-2 py-1 text-white/70 text-sm">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-white/60">Sort</span>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('tag')"
          >
            <span>Tag</span>
            <span
              v-if="sortKey==='tag' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='tag' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('title')"
          >
            <span>Title</span>
            <span
              v-if="sortKey==='title' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='title' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('type')"
          >
            <span>Type</span>
            <span
              v-if="sortKey==='type' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='type' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('system')"
          >
            <span>System</span>
            <span
              v-if="sortKey==='system' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='system' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('space')"
          >
            <span>Location</span>
            <span
              v-if="sortKey==='space' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='space' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10"
            @click="setSort('status')"
          >
            <span>Status</span>
            <span
              v-if="sortKey==='status' && sortDir===1"
              class="text-xs"
            >▲</span>
            <span
              v-else-if="sortKey==='status' && sortDir===-1"
              class="text-xs"
            >▼</span>
            <span
              v-else
              class="text-xs opacity-40"
            >⇅</span>
          </button>
        </div>
      </div>

      <div class="flex flex-col gap-3 mt-2">
        <div
          v-for="e in paged"
          :key="e.id"
          class="rounded-xl bg-white/10 border border-white/10 p-2 flex flex-col md:flex-row md:items-center gap-2 shadow-sm"
        >
          <RouterLink
            :to="equipmentEditTo(e)"
            class="flex-1 min-w-0"
            tabindex="0"
            style="text-decoration: none;"
          >
            <div class="flex-1 min-w-0 flex flex-col md:flex-row md:items-center gap-2 md:gap-3">
              <div class="flex flex-col min-w-[70px] items-start">
                <div class="text-xs text-white/60">
                  Tag
                </div>
                <div class="text-lg font-bold text-white">
                  {{ e.tag || '-' }}
                </div>
              </div>
              <div class="flex-1 min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  <span class="text-xs text-white/60">Title:</span>
                  <span class="text-base font-semibold text-white truncate">{{ e.title || '-' }}</span>
                </div>
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  <span class="text-xs text-white/60">Type:</span>
                  <span
                    v-if="e.type"
                    class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80"
                  >{{ e.type }}</span>
                  <span
                    v-else
                    class="text-xs text-white/40"
                  >N/A</span>
                  <span class="text-xs text-white/60 ml-4">System:</span>
                  <span
                    v-if="e.system"
                    class="text-xs px-2 py-0.5 rounded-full bg-white/10 text-white/80"
                  >{{ e.system }}</span>
                  <span
                    v-else
                    class="text-xs text-white/40"
                  >N/A</span>
                  <span class="text-xs text-white/60 ml-4">Status:</span>
                  <span
                    v-if="e.status"
                    :class="statusBadgeClassEquipment(e.status) + ' text-xs px-2 py-0.5 rounded-full'"
                  >{{ e.status }}</span>
                  <span
                    v-else
                    class="text-xs text-white/40"
                  >N/A</span>
                </div>
                <div class="w-full border-t border-dashed border-white/30 my-1" />
                <div class="flex flex-wrap gap-4 text-xs text-white/60 mt-1">
                  <span v-if="equipmentSpaceChain(e)"><span class="text-white/80">Location:</span> {{ equipmentSpaceChain(e) }}</span>
                  <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-white/80">
                    <span class="font-semibold">{{ countNum((e as any).checklistsCount) }}</span>
                    <span>Checklists</span>
                  </span>
                  <span
                    v-if="checklistSystemSummary(e)"
                    class="text-[11px] text-white/60"
                    :title="checklistSystemSummary(e)"
                  >
                    ({{ checklistSystemSummary(e) }})
                  </span>
                  <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-white/80">
                    <span class="font-semibold">{{ countNum((e as any).fptCount) }}</span>
                    <span>FPT</span>
                  </span>
                  <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-white/80">
                    <span class="font-semibold">{{ countNum((e as any).issuesCount) }}</span>
                    <span>Issues</span>
                  </span>
                </div>
              </div>
            </div>
          </RouterLink>
          <div class="flex flex-col items-end min-w-[160px] justify-end gap-1">
            <div class="flex items-center justify-end gap-2">
              <RouterLink
                :to="equipmentEditTo(e)"
                class="w-8 h-8 grid place-items-center rounded-lg bg-white/6 hover:bg-white/10 text-white border border-white/10"
                aria-label="Open"
                :title="'Open ' + (e.title || e.tag)"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                ><path
                  d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"
                  stroke-width="1.5"
                /><circle
                  cx="12"
                  cy="12"
                  r="3"
                  stroke-width="1.5"
                /></svg>
              </RouterLink>
              <button
                class="w-8 h-8 grid place-items-center rounded-lg bg-white/6 hover:bg-white/10 text-white border border-white/10"
                aria-label="Duplicate"
                title="Duplicate"
                @click="duplicateEquipment(e)"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                >
                  <rect
                    x="9"
                    y="3"
                    width="12"
                    height="12"
                    rx="2"
                    stroke-width="1.5"
                  />
                  <rect
                    x="3"
                    y="9"
                    width="12"
                    height="12"
                    rx="2"
                    stroke-width="1.5"
                  />
                </svg>
              </button>
              <button
                class="w-8 h-8 grid place-items-center rounded-lg bg-white/6 hover:bg-white/10 text-white border border-white/10"
                aria-label="Edit"
                @click="openEdit(e)"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                ><path
                  d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25z"
                  stroke-width="1.5"
                /><path
                  d="M14.06 6.19l1.77-1.77a1.5 1.5 0 0 1 2.12 0l1.63 1.63a1.5 1.5 0 0 1 0 2.12l-1.77 1.77"
                  stroke-width="1.5"
                /></svg>
              </button>
              <button
                class="w-8 h-8 grid place-items-center rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-200 border border-red-500/30"
                aria-label="Delete"
                @click="confirmRemove(e)"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  class="w-4 h-4"
                ><path
                  d="M6 7h12"
                  stroke-width="1.5"
                  stroke-linecap="round"
                /><path
                  d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"
                  stroke-width="1.5"
                /><rect
                  x="6"
                  y="7"
                  width="12"
                  height="14"
                  rx="2"
                  stroke-width="1.5"
                /><path
                  d="M10 11v6M14 11v6"
                  stroke-width="1.5"
                  stroke-linecap="round"
                /></svg>
              </button>
            </div>
            <div class="flex items-center justify-end gap-2 text-[11px]">
              <RouterLink
                :to="equipmentEditTo(e, 'Checklists')"
                class="text-white/70 hover:text-white underline underline-offset-2"
                title="Open Checklists tab"
              >
                Checklists
              </RouterLink>
              <RouterLink
                :to="equipmentEditTo(e, 'FPT')"
                class="text-white/70 hover:text-white underline underline-offset-2"
                title="Open FPT tab"
              >
                FPT
              </RouterLink>
              <RouterLink
                :to="equipmentEditTo(e, 'Issues')"
                class="text-white/70 hover:text-white underline underline-offset-2"
                title="Open Issues tab"
              >
                Issues
              </RouterLink>
            </div>
          </div>
        </div>

        <div
          v-if="!loading && !Number(serverTotal) && !serverEquipment.length"
          class="p-6 text-white/60 text-center"
        >
          No equipment yet.
        </div>
        <div
          v-else-if="!loading && !filtered.length"
          class="p-6 text-white/60 text-center"
        >
          No matching equipment.
        </div>
        <div v-if="loading">
          <Spinner />
        </div>
      </div>
      <!-- pagination controls -->
      <div
        v-if="filtered.length"
        class="grid gap-2 px-2 py-3 text-white/70 text-sm md:grid-cols-[1fr_auto_1fr] md:items-center"
      >
        <div class="flex items-center gap-2 md:justify-self-start">
          <span>Rows per page</span>
          <select
            v-model.number="pageSize"
            class="px-2 py-1 rounded bg-white/10 border border-white/20 text-white text-sm"
          >
            <option
              v-for="s in pageSizes"
              :key="s"
              :value="s"
            >
              {{ s }}
            </option>
          </select>
          <span class="ml-2">{{ startItem }}–{{ endItem }} of {{ displayTotal }}</span>
        </div>
        <div class="flex items-center gap-1 md:justify-self-center">
          <button
            :disabled="page === 1"
            class="px-2 py-1 rounded border border-white/20 bg-white/5 disabled:opacity-40"
            @click="prevPage"
          >
            Prev
          </button>
          <span class="px-2">Page {{ page }} / {{ totalPages }}</span>
          <button
            :disabled="page === totalPages"
            class="px-2 py-1 rounded border border-white/20 bg-white/5 disabled:opacity-40"
            @click="nextPage"
          >
            Next
          </button>
        </div>
        <div
          aria-hidden="true"
          class="hidden md:block"
        />
      </div>
    </div>

    <Modal
      v-model="modalOpen"
      panel-class="max-w-[640px]"
    >
      <template #header>
        <div class="flex items-center justify-between">
          <h2 class="text-lg font-semibold">
            {{ editing ? 'Edit Equipment' : 'Create Equipment' }}
          </h2>
          <button
            class="px-2 py-1 rounded bg-white/10 hover:bg-white/20 border border-white/20"
            @click="closeModal"
          >
            ✕
          </button>
        </div>
      </template>

      <form @submit.prevent="save">
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-sm text-white/70">Tag</label>
            <input
              v-model="form.tag"
              type="text"
              required
              class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-gray-300 placeholder-gray-400"
            >
          </div>
          <div>
            <label class="text-sm text-white/70">Type</label>
            <div class="relative">
              <button
                type="button"
                class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-left flex items-center justify-between text-gray-300"
                @click="showModalTypeOptions"
                @keydown.down.prevent="onModalTypeArrow(1)"
                @keydown.up.prevent="onModalTypeArrow(-1)"
                @keydown.enter.prevent="chooseHighlightedModalType"
                @keydown.esc="hideModalTypeDropdown"
                @blur="hideModalTypeDropdown"
                @wheel.prevent="(e) => onModalTypeArrow(e.deltaY > 0 ? 1 : -1)"
              >
                <span>{{ (!form.type ? 'Select type' : (modalTypeOptions.find(opt => !opt.disabled && opt.value === form.type)?.text || form.type)) }}</span>
                <svg
                  class="w-4 h-4 text-white/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              <div
                v-if="showModalTypeDropdown"
                class="absolute left-0 right-0 mt-1 rounded-xl bg-black/60 backdrop-blur-xl border border-white/20 shadow-xl ring-1 ring-white/20 z-20 max-h-64 overflow-auto"
              >
                <div class="py-1">
                  <template
                    v-for="(opt, i) in modalTypeOptions"
                    :key="opt.key"
                  >
                    <div
                      v-if="opt.separator"
                      class="px-3 py-2 text-[11px] uppercase tracking-wider text-white/55 bg-white/5 border-t border-white/10"
                    >
                      {{ opt.text }}
                    </div>
                    <button
                      v-else
                      type="button"
                      class="w-full px-3 py-2 text-left text-white/90"
                      :class="i === highlightedModalTypeIndex ? 'bg-white/20' : 'hover:bg-white/10'"
                      @click="selectModalType(opt.value)"
                    >
                      {{ opt.text }}
                    </button>
                  </template>
                </div>
              </div>
            </div>
          </div>
          <div class="col-span-2">
            <label class="text-sm text-white/70">Title</label>
            <input
              v-model="form.title"
              type="text"
              required
              class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-gray-300 placeholder-gray-400"
            >
          </div>
          <div>
            <label class="text-sm text-white/70">System</label>
            <div class="relative">
              <button
                type="button"
                class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-left flex items-center justify-between text-gray-300"
                @click="showModalSystemOptions"
                @keydown.down.prevent="onModalSystemArrow(1)"
                @keydown.up.prevent="onModalSystemArrow(-1)"
                @keydown.enter.prevent="chooseHighlightedModalSystem"
                @keydown.esc="hideModalSystemDropdown"
                @blur="hideModalSystemDropdown"
                @wheel.prevent="(e) => onModalSystemArrow(e.deltaY > 0 ? 1 : -1)"
              >
                <span>{{ modalSystemOptions.find(opt => opt.value === form.system)?.text || form.system || 'Select System' }}</span>
                <svg
                  class="w-4 h-4 text-white/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              <div
                v-if="showModalSystemDropdown"
                class="absolute left-0 right-0 mt-1 rounded-xl bg-black/60 backdrop-blur-xl border border-white/20 shadow-xl ring-1 ring-white/20 z-20 max-h-64 overflow-auto"
              >
                <div class="py-1">
                  <button
                    v-for="(opt, i) in modalSystemOptions"
                    :key="opt.value"
                    type="button"
                    class="w-full px-3 py-2 text-left text-white/90"
                    :class="i === highlightedModalSystemIndex ? 'bg-white/20' : 'hover:bg-white/10'"
                    @click="selectModalSystem(opt.value)"
                  >
                    {{ opt.text }}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div>
            <label class="text-sm text-white/70">Status</label>
            <div class="relative">
              <button
                type="button"
                class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-left flex items-center justify-between text-gray-300"
                @click="showModalStatusOptions"
                @keydown.down.prevent="onModalStatusArrow(1)"
                @keydown.up.prevent="onModalStatusArrow(-1)"
                @keydown.enter.prevent="chooseHighlightedModalStatus"
                @keydown.esc="hideModalStatusDropdown"
                @blur="hideModalStatusDropdown"
                @wheel.prevent="(e) => onModalStatusArrow(e.deltaY > 0 ? 1 : -1)"
              >
                <span>{{ form.status || 'Select Status' }}</span>
                <svg
                  class="w-4 h-4 text-white/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              <div
                v-if="showModalStatusDropdown"
                class="absolute left-0 right-0 mt-1 rounded-xl bg-black/60 backdrop-blur-xl border border-white/20 shadow-xl ring-1 ring-white/20 z-20 max-h-64 overflow-auto"
              >
                <div class="py-1">
                  <button
                    v-for="(status, i) in statuses"
                    :key="status"
                    type="button"
                    class="w-full px-3 py-2 text-left text-white/90"
                    :class="i === highlightedModalStatusIndex ? 'bg-white/20' : 'hover:bg-white/10'"
                    @click="selectModalStatus(status)"
                  >
                    {{ status }}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div class="col-span-2">
            <label class="text-sm text-white/70">Space</label>
            <div class="relative">
              <button
                type="button"
                class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-left flex items-center justify-between text-gray-300"
                @click="showModalSpaceOptions"
                @keydown.down.prevent="onModalSpaceArrow(1)"
                @keydown.up.prevent="onModalSpaceArrow(-1)"
                @keydown.enter.prevent="chooseHighlightedModalSpace"
                @keydown.esc="hideModalSpaceDropdown"
                @blur="hideModalSpaceDropdown"
                @wheel.prevent="(e) => onModalSpaceArrow(e.deltaY > 0 ? 1 : -1)"
              >
                <span>{{ (form as any).spaceId ? parentOptions.find(p => p.id === (form as any).spaceId)?.title + ' (' + parentOptions.find(p => p.id === (form as any).spaceId)?.type + ')' : 'None' }}</span>
                <svg
                  class="w-4 h-4 text-white/50"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              <div
                v-if="showModalSpaceDropdown"
                class="absolute left-0 right-0 mt-1 rounded-xl bg-black/60 backdrop-blur-xl border border-white/20 shadow-xl ring-1 ring-white/20 z-20 max-h-64 overflow-auto"
              >
                <div class="py-1">
                  <button
                    type="button"
                    class="w-full px-3 py-2 text-left text-white/90"
                    :class="highlightedModalSpaceIndex === -1 ? 'bg-white/20' : 'hover:bg-white/10'"
                    @click="selectModalSpace('')"
                  >
                    None
                  </button>
                  <button
                    v-for="(p, i) in parentOptions"
                    :key="p.id"
                    type="button"
                    class="w-full px-3 py-2 text-left text-white/90"
                    :class="i === highlightedModalSpaceIndex ? 'bg-white/20' : 'hover:bg-white/10'"
                    @click="p.id && selectModalSpace(p.id)"
                  >
                    {{ p.title }} ({{ p.type }})
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div class="col-span-2">
            <label class="text-sm text-white/70">Description</label>
            <textarea
              v-model="form.description"
              rows="3"
              class="w-full px-3 py-2 rounded bg-white/10 border border-white/20 text-gray-300 placeholder-gray-400"
            />
          </div>
        </div>
        <div class="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            class="px-3 py-2 rounded bg-white/10 border border-white/20 hover:bg-white/20"
            @click="closeModal"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="px-3 py-2 rounded bg-white/20 border border-white/30 hover:bg-white/30"
          >
            Save
          </button>
        </div>
      </form>
    </Modal>

    <!-- Upload equipment modal -->
    <Modal
      v-model="showUploadDialog"
      :panel-class="'max-w-3xl'"
    >
      <template #header>
        <div class="flex items-center justify-between">
          <div class="text-lg">
            Upload equipment
          </div>
        </div>
      </template>
      <div class="space-y-4">
        <div class="text-sm text-white/70">
          Upload an XLSX exported from this page (recommended) or use the template.
        </div>
        <div>
          <div class="flex items-center justify-between gap-3">
            <input
              type="file"
              accept=".xlsx, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel"
              class="block w-full text-sm"
              @change="onUploadFileChange"
            >
            <button
              type="button"
              class="shrink-0 px-2 py-1.5 text-xs rounded-md bg-white/10 hover:bg-white/15 border border-white/15 text-white"
              @click="downloadUploadTemplate"
            >
              Download XLSX template
            </button>
          </div>
          <div
            v-if="uploadFileName"
            class="mt-1 text-xs text-white/60"
          >
            Selected: {{ uploadFileName }}
          </div>
        </div>
        <div
          v-if="validUploadRows.length"
          class="flex items-center gap-3 text-sm"
        >
          <div class="text-white/70">
            When tag exists:
          </div>
          <label class="inline-flex items-center gap-2">
            <input
              v-model="duplicateMode"
              type="radio"
              value="update"
              class="accent-emerald-400"
            >
            <span>Update existing</span>
          </label>
          <label class="inline-flex items-center gap-2">
            <input
              v-model="duplicateMode"
              type="radio"
              value="skip"
              class="accent-emerald-400"
            >
            <span>Skip row</span>
          </label>
        </div>
        <div
          v-if="uploadParsing"
          class="text-sm text-white/70"
        >
          Parsing…
        </div>
        <div
          v-if="uploadError"
          class="text-sm text-red-300"
        >
          {{ uploadError }}
        </div>

        <div
          v-if="uploadRows.length"
          class="rounded-md bg-white/5 border border-white/10"
        >
          <div class="px-3 py-2 text-xs text-white/60 flex items-center justify-between">
            <div>
              <span class="text-white/80">{{ uploadRows.length }}</span> rows parsed.
              <span
                v-if="uploadDuplicateTags.length"
                class="ml-2"
              >Duplicates: {{ uploadDuplicateTags.length }}</span>
              <span
                v-if="uploadInvalidRowsCount"
                class="ml-2"
              >Invalid: {{ uploadInvalidRowsCount }}</span>
              <span
                v-if="validUploadRows.length"
                class="ml-2"
              >Create: {{ plannedCreateCount }}</span>
              <span
                v-if="validUploadRows.length"
                class="ml-2"
              >Update: {{ plannedUpdateCount }}</span>
              <span
                v-if="validUploadRows.length && duplicateMode === 'skip'"
                class="ml-2"
              >Skip: {{ plannedSkipCount }}</span>
            </div>
          </div>
          <div class="max-h-64 overflow-auto">
            <table class="min-w-full text-xs">
              <thead class="bg-white/5 text-white/70">
                <tr>
                  <th class="px-2 py-1 text-left">
                    Tag
                  </th>
                  <th class="px-2 py-1 text-left">
                    Type
                  </th>
                  <th class="px-2 py-1 text-left">
                    Title
                  </th>
                  <th class="px-2 py-1 text-left">
                    System
                  </th>
                  <th class="px-2 py-1 text-left">
                    Status
                  </th>
                  <th class="px-2 py-1 text-left">
                    Space
                  </th>
                  <th class="px-2 py-1 text-left">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(r, i) in uploadRows.slice(0, 10)"
                  :key="i"
                  class="border-t border-white/10"
                >
                  <td class="px-2 py-1">
                    {{ r.tag }}
                  </td>
                  <td class="px-2 py-1">
                    {{ r.type }}
                  </td>
                  <td class="px-2 py-1 truncate">
                    {{ r.title }}
                  </td>
                  <td class="px-2 py-1">
                    {{ r.system }}
                  </td>
                  <td class="px-2 py-1">
                    {{ r.status }}
                  </td>
                  <td class="px-2 py-1 truncate">
                    {{ r.space }}
                  </td>
                  <td class="px-2 py-1">
                    <span
                      v-if="rowAction(r) === 'create'"
                      class="inline-block px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-100"
                    >Create</span>
                    <span
                      v-else-if="rowAction(r) === 'update'"
                      class="inline-block px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-100"
                    >Update</span>
                    <span
                      v-else
                      class="inline-block px-2 py-0.5 rounded-full bg-white/10 border border-white/20 text-white/70"
                    >Skip</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-if="uploadRows.length > 10"
            class="px-3 py-1 text-xs text-white/60"
          >
            +{{ uploadRows.length - 10 }} more…
          </div>
        </div>
      </div>
      <template #footer>
        <div class="flex items-center justify-between gap-3">
          <div
            v-if="uploadDuplicateTags.length"
            class="text-xs text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-md px-2 py-1"
          >
            <template v-if="duplicateMode === 'update'">
              Duplicate tags detected. Matching rows will update existing equipment.
            </template>
            <template v-else>
              Duplicate tags detected. Matching rows will be skipped.
            </template>
          </div>
          <div class="flex items-center gap-2">
            <button
              class="px-3 py-2 rounded-md bg-white/10 border border-white/20 hover:bg-white/15"
              @click="showUploadDialog = false"
            >
              Cancel
            </button>
            <button
              :disabled="creating || validUploadRows.length === 0"
              class="px-3 py-2 rounded-md border text-emerald-100 hover:bg-emerald-500/20"
              :class="[(creating || validUploadRows.length === 0) ? 'opacity-60 cursor-not-allowed' : '', uploadDuplicateTags.length ? 'bg-amber-500/10 border-amber-400/40 text-amber-100 hover:bg-amber-500/20' : 'bg-emerald-500/20 border-emerald-400/50']"
              @click="submitUploadCreate"
            >
              <span v-if="creating">Processing…</span>
              <span v-else>Import</span>
            </button>
          </div>
        </div>
      </template>
    </Modal>

    <BulkAutoTagModal
      v-model="showAutoTagModal"
      :project-id="resolvedProjectId"
      entity-type="equipment"
      :allowed-tags="projectAllowedTags"
      :items="autoTagEquipmentItems"
      :can-suggest="canAutoTagEquipmentPage"
      :apply-tags="applyEquipmentTags"
    />
  </section>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import BreadCrumbs from '../../components/BreadCrumbs.vue'
import SearchPill from '../../components/SearchPill.vue'
import Spinner from '../../components/Spinner.vue'
import http from '../../utils/http'
import { useProjectStore } from '../../stores/project'
import { useAuthStore } from '../../stores/auth'
import { useSpacesStore } from '../../stores/spaces'
import { useEquipmentStore, type Equipment } from '../../stores/equipment'
import ListReportMenu from '../../reports/components/ListReportMenu.vue'
import { EQUIPMENT_COLUMNS } from '../../reports/data/columns'
import { useLocal } from '../../data/offlineGate'
import lists from '../../lists.js'
import { useUiStore } from '../../stores/ui'
  import { confirm as inlineConfirm } from '../../utils/confirm'
  import { runCoachmarkOnce } from '../../utils/coachmarks'
  import { findTeamMember } from '../../utils/checklistAccess'
  import Modal from '../../components/Modal.vue'
import EquipmentListCharts from '../../components/charts/EquipmentListCharts.vue'
import type { EquipmentAnalytics } from '../../components/charts/EquipmentListCharts.vue'
import BulkAutoTagModal from '../../components/BulkAutoTagModal.vue'
import * as XLSX from 'xlsx'

const projectStore = useProjectStore()
const auth = useAuthStore()
const spacesStore = useSpacesStore()
const equipmentStore = useEquipmentStore()
const ui = useUiStore()
const showAutoTagModal = ref(false)

const resolvedProjectId = computed(() => String(projectStore.currentProjectId || localStorage.getItem('selectedProjectId') || '').trim())
const projectAllowedTags = computed(() => Array.isArray((projectStore.currentProject as any)?.tags) ? (projectStore.currentProject as any).tags : [])
const canAutoTagEquipmentPage = computed(() => {
  const pid = resolvedProjectId.value
  if (!pid) return false
  const p: any = projectStore.currentProject || {}
  if (p.ai && p.ai.enabled === false) return false
  const tier = String(p.subscriptionTier || '').toLowerCase()
  const hasFeature = Boolean(p.subscriptionFeatures && (p.subscriptionFeatures.ai === true || p.subscriptionFeatures.AI === true))
  return tier === 'premium' || hasFeature
})

const assetStatusValues = Array.isArray(lists.assetStatuses)
  ? lists.assetStatuses
    .map((opt: any) => String(opt?.value || '').trim())
    .filter(Boolean)
  : []

  const search = ref('')
  const typeFilter = ref('')
  const statusFilter = ref('')
    const systemFilter = ref('')
    const onlyWithChecklists = ref(false)
    const myChecklistsOnly = ref(false)
    const onlyWithFpt = ref(false)
    const onlyWithIssues = ref(false)
    const checklistSystemFilter = ref('')
  const locationFilter = ref('')
  const tagsFilter = ref('')
  const showAdvancedFilters = ref(false)
  const showFiltersModal = ref(false)
const serverTypes = ref<string[]>([])
const serverStatuses = ref<string[]>([])
const serverSystems = ref<string[]>([])
const serverTypeCounts = ref<Record<string, number>>({})
const serverStatusCounts = ref<Record<string, number>>({})
const serverSystemCounts = ref<Record<string, number>>({})
const modalOpen = ref(false)
const editing = ref(false)
const form = ref<Equipment>({ tag: '', title: '', type: '', system: '', status: 'Not Started', description: '', projectId: '' })
const statuses = computed(() => {
  const base = [...assetStatusValues]
  const current = String(form.value.status || '').trim()
  if (current && !base.includes(current)) base.unshift(current)
  return base
})
const creating = ref(false)
const duplicateMode = ref<'update' | 'skip'>('update')

const equipment = computed(() => equipmentStore.items)
const loading = computed(() => equipmentStore.loading)

function readChartsPreference(): boolean {
  try {
    const raw = sessionStorage.getItem('equipmentListCharts:open')
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch (e) { /* ignore */ }
  try {
    const v = (auth.user as any)?.contact?.ui?.equipmentListChartsDefault
    if (v === true) return true
    if (v === false) return false
  } catch (e) { /* ignore */ }
  return false
}

const showAnalytics = ref(readChartsPreference())
const analyticsLoading = ref(false)
const equipmentAnalytics = ref<EquipmentAnalytics | null>(null)
const analyticsForProjectId = ref('')

const parentMap = computed(() => spacesStore.byId)

function countNum(n: any): number {
  const v = Number(n)
  return Number.isFinite(v) && v >= 0 ? v : 0
}

  function normalizeKey(s: any): string {
    return String(s || '').trim().toLowerCase()
  }

  const currentProjectRole = computed(() => {
    // The team entry holds the role; the copy on the account is just "user" for people who were invited.
    const teamRole = String(findTeamMember(projectStore.currentProject, (auth as any)?.user)?.role || '').trim()
    if (teamRole) return teamRole
    const pid = String(projectStore.currentProjectId || localStorage.getItem('selectedProjectId') || '').trim()
    const candidates: any[] = []
    if ((auth as any)?.user) candidates.push((auth as any).user)
    try {
      const raw = localStorage.getItem('user')
      if (raw) candidates.push(JSON.parse(raw))
    } catch (e) { /* ignore */ }

    for (const u of candidates) {
      const direct = String(u?.project?.role || '').trim()
      if (direct) return direct
      const list = Array.isArray(u?.projects) ? u.projects : []
      if (!pid || !list.length) continue
      const found = list.find((p: any) => {
        if (!p) return false
        if (typeof p === 'string') return String(p) === pid
        return String(p._id || p.id || '') === pid
      })
      const role = String(found?.role || '').trim()
      if (role) return role
    }
    return ''
  })

  function toggleMyChecklists() {
    const role = String(currentProjectRole.value || '').trim()
    if (!myChecklistsOnly.value) {
      if (!role) {
        ui.showError('No project role found for this user')
        return
      }
      myChecklistsOnly.value = true
      onlyWithChecklists.value = true
    } else {
      myChecklistsOnly.value = false
    }
    page.value = 1
  }

function hasChecklistSystem(e: any, sys: string): boolean {
  const want = normalizeKey(sys)
  if (!want) return true
  const items: Array<any> = Array.isArray(e?.checklistsBySystem) ? e.checklistsBySystem : []
  return items.some((x) => normalizeKey(x?.system) === want && countNum(x?.count) > 0)
}

function checklistCountForEquipment(e: any): number {
  const direct = countNum(e?.checklistsCount)
  if (direct > 0) return direct
  const items: Array<any> = Array.isArray(e?.checklistsBySystem) ? e.checklistsBySystem : []
  return items.reduce((sum, x) => sum + countNum(x?.count), 0)
}

function checklistSystemSummary(e: any): string {
  const items: Array<any> = Array.isArray(e?.checklistsBySystem) ? e.checklistsBySystem : []
  const parts = items
    .filter((x) => x && x.system)
    .map((x) => `${String(x.system)} ${countNum(x.count)}`)
  if (parts.length <= 4) return parts.join(' · ')
  return `${parts.slice(0, 4).join(' · ')} · +${parts.length - 4} more`
}

const checklistsTotalCount = computed(() => {
  const serverVal = Number(serverChecklistsTotalCount.value || 0)
  if (serverVal > 0) return serverVal
  const base = listEquipment.value || []
  return base.reduce((sum: number, e: any) => sum + checklistCountForEquipment(e), 0)
})

const checklistsBySystemCounts = computed<Record<string, number>>(() => {
  const m: Record<string, number> = {}
  const serverItems = serverChecklistSystems.value || []
  if (Array.isArray(serverItems) && serverItems.length) {
    for (const x of serverItems) {
      const key = normalizeKey((x as any)?.system)
      if (!key) continue
      const cnt = countNum((x as any)?.count)
      if (cnt <= 0) continue
      m[key] = (m[key] || 0) + cnt
    }
    return m
  }
  const base = listEquipment.value || []
  for (const e of base as any[]) {
    const items: Array<any> = Array.isArray(e?.checklistsBySystem) ? e.checklistsBySystem : []
    for (const x of items) {
      const key = normalizeKey(x?.system)
      if (!key) continue
      const cnt = countNum(x?.count)
      if (cnt <= 0) continue
      m[key] = (m[key] || 0) + cnt
    }
  }
  return m
})

function checklistSystemCountFor(value: string): number {
  const key = normalizeKey(value)
  if (!key) return 0
  return checklistsBySystemCounts.value[key] || 0
}

const fptTotalCount = computed(() => {
  const serverVal = Number(serverFptTotalCount.value || 0)
  if (serverVal > 0) return serverVal
  const base = listEquipment.value || []
  return base.reduce((sum: number, e: any) => sum + countNum((e as any)?.fptCount), 0)
})

const issuesTotalCount = computed(() => {
  const serverVal = Number(serverIssuesTotalCount.value || 0)
  if (serverVal > 0) return serverVal
  const base = listEquipment.value || []
  return base.reduce((sum: number, e: any) => sum + countNum((e as any)?.issuesCount), 0)
})

function equipmentEditTo(e: any, tab?: 'Checklists' | 'FPT' | 'Issues') {
  const id = String(e?.id || (e as any)?._id || '')
  const to: any = { name: 'equipment-edit', params: { id } }
  if (tab) to.query = { tab }
  return to
}

function equipmentSpaceChain(e?: any) {
  if (!e) return ''
  const chain = String((e as any).spaceChain || '').trim()
  if (chain) return chain
  const sid = (e as any).spaceId || (e as any).space
  return spaceParentChainLabelById(sid)
}

function spaceParentChainLabelById(spaceId?: string | null) {
  try {
    const pid = spaceId ? String(spaceId) : ''
    if (!pid) return ''
    let cur: any = parentMap.value[pid] || (spacesStore.items || []).find((s: any) => String(s.id || s._id) === pid)
    if (!cur) return ''
    const parts: string[] = []
    let depth = 0
    while (cur && depth < 20) {
      const title = String(cur.title || cur.tag || '')
      if (title) parts.unshift(title)
      const parentId = cur.parentSpace || cur.parent || null
      if (!parentId) break
      cur = parentMap.value[String(parentId)] || (spacesStore.items || []).find((x: any) => String(x.id || x._id) === String(parentId))
      depth++
    }
    return parts.join(' > ')
  } catch (e) {
    return ''
  }
}

function isoDateOnly(value: any): string {
  if (!value) return ''
  try {
    if (value instanceof Date) return value.toISOString().slice(0, 10)
    const s = String(value).trim()
    if (!s) return ''
    // if it's an ISO string, keep YYYY-MM-DD
    const d = s.length >= 10 ? s.slice(0, 10) : ''
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ''
  } catch (e) {
    return ''
  }
}

// Use server-provided page when available; otherwise fall back to full store list
  const filtered = computed(() => {
    const q = search.value.trim().toLowerCase()
    const t = typeFilter.value
    const s = statusFilter.value
    const sys = systemFilter.value
    const reqChecklists = onlyWithChecklists.value
    const myRole = String(currentProjectRole.value || '').trim()
    const requireMyChecklists = myChecklistsOnly.value && !!myRole
    const reqFpt = onlyWithFpt.value
    const reqIssues = onlyWithIssues.value
    const checklistSys = checklistSystemFilter.value
    const loc = String(locationFilter.value || '').trim().toLowerCase()
    
  const wantTags = String(tagsFilter.value || '')
    .split(',')
    .map(s => String(s || '').trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 30)

    const baseList = serverFetchedOnce.value ? listEquipment.value : equipment.value
    return (baseList || []).filter(e => {
      if (t && e.type !== t) return false
      if (s && e.status !== s) return false
      if (sys && String(e.system || '').toLowerCase() !== String(sys)) return false
      if (reqChecklists && countNum((e as any).checklistsCount) <= 0) return false
      if (reqChecklists && checklistSys && !hasChecklistSystem(e, checklistSys)) return false
      // Only enforce locally before the first server fetch; once server paging is active, rely on server-side filtering.
      if (!serverFetchedOnce.value && requireMyChecklists) {
        const sections: any[] = Array.isArray((e as any)?.checklists) ? (e as any).checklists : []
        const ok = sections.some((sec: any) => String(sec?.responsible || '').trim() === myRole)
        if (!ok) return false
      }
      if (reqFpt && countNum((e as any).fptCount) <= 0) return false
      if (reqIssues && countNum((e as any).issuesCount) <= 0) return false
      if (loc) {
        const chain = String(equipmentSpaceChain(e) || '').toLowerCase()
        if (!chain.includes(loc)) return false
    }
    if (wantTags.length) {
      const tagsArr: any[] = Array.isArray((e as any)?.tags) ? (e as any).tags : []
      const tagSet = new Set(tagsArr.map(t => String(t || '').trim().toLowerCase()).filter(Boolean))
      if (!wantTags.some(t => tagSet.has(t))) return false
    }
    if (!q) return true
    const fields = [e.tag || '', e.title || '', e.type || '', e.system || ''].map(f => f.toLowerCase())
    return fields.some(f => f.includes(q))
  })
})

// Sorting state for equipment table
const sortKey = ref('')
const sortDir = ref(1) // 1 = asc, -1 = desc

const sorted = computed(() => {
  if (!sortKey.value) return filtered.value
  const arr = [...filtered.value]
  arr.sort((a: any, b: any) => {
    let av: string
    let bv: string
    if (sortKey.value === 'space') {
      av = String(equipmentSpaceChain(a) || '').toLowerCase()
      bv = String(equipmentSpaceChain(b) || '').toLowerCase()
    } else {
      av = String((a?.[sortKey.value] ?? '')).toLowerCase()
      bv = String((b?.[sortKey.value] ?? '')).toLowerCase()
    }
    if (av < bv) return -1 * sortDir.value
    if (av > bv) return 1 * sortDir.value
    return 0
  })
  return arr
})

function setSort(key: string) {
  if (sortKey.value === key) sortDir.value = -sortDir.value
  else { sortKey.value = key; sortDir.value = 1 }
  page.value = 1
}

// Persist list view state (search/sort/filters) per project to sessionStorage
const stateStorageKey = computed(() => `equipmentListState:${projectStore.currentProjectId || 'global'}`)
function loadListState() {
  try {
    const raw = sessionStorage.getItem(stateStorageKey.value)
    if (!raw) return
    const data = JSON.parse(raw)
    if (data && typeof data === 'object') {
      if (typeof data.search === 'string') search.value = data.search
      if (typeof data.typeFilter === 'string') typeFilter.value = data.typeFilter
      if (typeof data.statusFilter === 'string') statusFilter.value = data.statusFilter
      if (typeof data.systemFilter === 'string') systemFilter.value = data.systemFilter
        if (typeof data.onlyWithChecklists === 'boolean') onlyWithChecklists.value = data.onlyWithChecklists
        if (typeof data.myChecklistsOnly === 'boolean') myChecklistsOnly.value = data.myChecklistsOnly
        if (typeof data.onlyWithFpt === 'boolean') onlyWithFpt.value = data.onlyWithFpt
        if (typeof data.onlyWithIssues === 'boolean') onlyWithIssues.value = data.onlyWithIssues
      if (typeof data.checklistSystemFilter === 'string') checklistSystemFilter.value = data.checklistSystemFilter
      if (typeof data.locationFilter === 'string') locationFilter.value = data.locationFilter
      if (typeof data.tagsFilter === 'string') tagsFilter.value = data.tagsFilter
      if (typeof data.sortKey === 'string') sortKey.value = data.sortKey
      if (data.sortDir === 1 || data.sortDir === -1) sortDir.value = data.sortDir
    }
  } catch (e) { /* ignore parse/storage errors */ }
}
function persistListState() {
  try {
    const data: any = {
      search: search.value || '',
      typeFilter: typeFilter.value || '',
      statusFilter: statusFilter.value || '',
      systemFilter: systemFilter.value || '',
      onlyWithChecklists: !!onlyWithChecklists.value,
      myChecklistsOnly: !!myChecklistsOnly.value,
      onlyWithFpt: !!onlyWithFpt.value,
      onlyWithIssues: !!onlyWithIssues.value,
      checklistSystemFilter: checklistSystemFilter.value || '',
      locationFilter: locationFilter.value || '',
      tagsFilter: tagsFilter.value || '',
      sortKey: sortKey.value || '',
      sortDir: sortDir.value,
    }
    sessionStorage.setItem(stateStorageKey.value, JSON.stringify(data))
  } catch (e) { /* ignore parse/storage errors */ }
}

function openFilters() {
  const isDesktop = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 768px)').matches
    : true

  if (isDesktop) {
    showFiltersModal.value = false
    showAdvancedFilters.value = !showAdvancedFilters.value
  } else {
    showAdvancedFilters.value = false
    showFiltersModal.value = true
  }
}

function clearAdvancedFilters() {
  locationFilter.value = ''
  tagsFilter.value = ''
  systemFilter.value = ''
  try { closeSystemMenu() } catch (e) { /* ignore */ }
}
const parentOptions = computed(() => spacesStore.items)

// options sourced from lists.js
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const filterTypeOptions = computed(() => {
  const base: Array<{ value: string; text: string }> = [{ value: '', text: 'All' }]
  const arr: Array<any> = (lists as any)?.equipmentTypes || []
  const seen = new Set<string>()
  for (const opt of arr) {
    if (!opt || !opt.value) continue
    if (seen.has(opt.value)) continue
    seen.add(String(opt.value))
    base.push({ value: String(opt.value), text: String(opt.text ?? opt.value) })
  }
  return base
})

const modalTypeOptions = computed(() => {
  const arr: Array<any> = (lists as any)?.equipmentTypes || []
  const out: Array<any> = []
  for (const opt of arr) {
    if (!opt) continue
    const value = opt.value !== undefined && opt.value !== null ? String(opt.value) : ''
    const text = String(opt.text ?? opt.value ?? '')

    // Keep discipline separators (e.g. "-- mechanical --") as non-selectable headers.
    const isSeparator = !value && /^\s*--/.test(text) && /--\s*$/.test(text)
    if (isSeparator) {
      out.push({ key: `sep:${text}`, value: '', text, disabled: true, separator: true })
      continue
    }

    // Ignore empty values like "All" in the create/edit modal.
    if (!value) continue

    out.push({ key: `opt:${value}`, value, text: text || value, disabled: false, separator: false })
  }
  return out
})

const modalSystemOptions = computed(() => {
  const arr: Array<any> = (lists as any)?.systemOptions || []
  return arr
    .filter((opt: any) => opt && (opt.value !== undefined))
    .map((opt: any) => ({ value: opt.value === null ? '' : String(opt.value), text: String(opt.text ?? opt.value) }))
})

// system filter options with counts based on current search/type/status filters
// server-driven page for equipment list
const serverEquipment = ref([])
const serverFetchedOnce = ref(false)
const serverTotal = ref(0)
const serverTotalAll = ref(0)
const serverChecklistsTotalCount = ref(0)
const serverChecklistSystems = ref<Array<{ system: string; count: number }>>([])
const serverFptTotalCount = ref(0)
const serverIssuesTotalCount = ref(0)
const listEquipment = computed(() => serverEquipment.value)

const checklistSystemOptions = computed(() => {
  const arr: Array<any> = (lists as any)?.systemOptions || []
  return arr
    .filter((opt: any) => opt && opt.value !== undefined && opt.value !== null && String(opt.value).trim())
    .map((opt: any) => ({ value: String(opt.value), text: String(opt.text ?? opt.value) }))
})

const checklistSystemFilterKey = computed(() => normalizeKey(checklistSystemFilter.value))
const checklistSystemFilterLabel = computed(() => {
  const key = checklistSystemFilterKey.value
  if (!key) return 'Any'
  const match = checklistSystemOptions.value.find((o) => normalizeKey(o.value) === key)
  return match ? match.text : checklistSystemFilter.value
})

const preSystemFiltered = computed(() => {
  const q = search.value.trim().toLowerCase()
  const t = typeFilter.value
  const s = statusFilter.value
  const base = listEquipment.value || []
  return base.filter(e => {
    if (t && e.type !== t) return false
    if (s && e.status !== s) return false
    if (!q) return true
    const fields = [e.tag || '', e.title || '', e.type || '', e.system || ''].map(f => f.toLowerCase())
    return fields.some(f => f.includes(q))
  })
})

const systemCounts = computed<Record<string, number>>(() => {
  const m: Record<string, number> = {}
  const normKey = (k: any) => String(k || '').trim().toLowerCase()
  const serverCounts = serverSystemCounts.value || {}
  if (Object.keys(serverCounts).length) {
    for (const [k, v] of Object.entries(serverCounts)) {
      const key = normKey(k)
      if (!key) continue
      m[key] = Number(v) || 0
    }
  }
  if (!Object.keys(m).length && Array.isArray(serverEquipment.value) && serverEquipment.value.length) {
    for (const e of serverEquipment.value as any[]) {
      const key = normKey((e as any).system)
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }
  if (!Object.keys(m).length) {
    for (const e of preSystemFiltered.value) {
      const key = normKey(e.system)
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }

  const facetSum = Object.entries(m)
    .filter(([k]) => k !== 'All')
    .reduce((acc, [, v]) => acc + (Number(v) || 0), 0)
  if (facetSum > 0) {
    m['All'] = facetSum
  } else {
    // "All" here means: total under current search/type/status filters, before applying system filter.
    m['All'] = preSystemFiltered.value.length
  }
  return m
})

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const systemFilterOptions = computed(() => {
  const base: Array<{ value: string; text: string }> = [{ value: '', text: 'All' }]
  const seen = new Set<string>()
  const entries = Object.entries(systemCounts.value || {})
  for (const [val, cnt] of entries) {
    if (!val) continue
    if (val === 'All') continue
    const valLower = String(val).toLowerCase()
    if (seen.has(valLower)) continue
    seen.add(valLower)
    const label = (lists as any)?.systemOptions?.find((o: any) => String(o.value).toLowerCase() === valLower)?.text || valLower
    base.push({ value: valLower, text: `${label} (${cnt})` })
  }
  // Add any configured systems not already present
  const arr: Array<any> = (lists as any)?.systemOptions || []
  for (const opt of arr) {
    if (!opt || opt.value === undefined || opt.value === null) continue
    const valLower = String(opt.value).toLowerCase()
    if (seen.has(valLower)) continue
    base.push({ value: valLower, text: `${String(opt.text ?? opt.value)}` })
  }
  return base
})

// Custom dropdown menus (Type/System/Status) like IssuesList.vue
const showTypeMenu = ref(false)
const showSystemMenu = ref(false)
const showStatusMenu = ref(false)
const showChecklistSystemMenu = ref(false)
const typeMenuRef = ref<HTMLElement | null>(null)
const systemMenuRef = ref<HTMLElement | null>(null)
const statusMenuRef = ref<HTMLElement | null>(null)
const checklistSystemMenuRef = ref<HTMLElement | null>(null)

// Modal dropdown state
const showModalTypeDropdown = ref(false)
const showModalSystemDropdown = ref(false)
const showModalStatusDropdown = ref(false)
const showModalSpaceDropdown = ref(false)
const highlightedModalTypeIndex = ref(-1)
const highlightedModalSystemIndex = ref(-1)
const highlightedModalStatusIndex = ref(-1)
const highlightedModalSpaceIndex = ref(-1)

function toggleTypeMenu() { showTypeMenu.value = !showTypeMenu.value }
function closeTypeMenu() { showTypeMenu.value = false }
function toggleSystemMenu() { showSystemMenu.value = !showSystemMenu.value }
function closeSystemMenu() { showSystemMenu.value = false }
function toggleStatusMenu() { showStatusMenu.value = !showStatusMenu.value }
function closeStatusMenu() { showStatusMenu.value = false }
function toggleChecklistSystemMenu() { showChecklistSystemMenu.value = !showChecklistSystemMenu.value }
function closeChecklistSystemMenu() { showChecklistSystemMenu.value = false }

function setChecklistSystemFilter(value: string) {
  checklistSystemFilter.value = String(value || '')
  closeChecklistSystemMenu()
  page.value = 1
}

function toggleOnlyWithChecklists() {
  onlyWithChecklists.value = !onlyWithChecklists.value
  if (!onlyWithChecklists.value) {
    checklistSystemFilter.value = ''
    myChecklistsOnly.value = false
    closeChecklistSystemMenu()
  }
  page.value = 1
}

function toggleOnlyWithFpt() {
  onlyWithFpt.value = !onlyWithFpt.value
  page.value = 1
}

function toggleOnlyWithIssues() {
  onlyWithIssues.value = !onlyWithIssues.value
  page.value = 1
}

function handleClickOutside(e: MouseEvent) {
  const tEl = typeMenuRef.value
  const sEl = systemMenuRef.value
  const stEl = statusMenuRef.value
  const csEl = checklistSystemMenuRef.value
  const target = e.target as Node
  if (tEl && !tEl.contains(target)) closeTypeMenu()
  if (sEl && !sEl.contains(target)) closeSystemMenu()
  if (stEl && !stEl.contains(target)) closeStatusMenu()
  if (csEl && !csEl.contains(target)) closeChecklistSystemMenu()
}
onMounted(() => {
  document.addEventListener('click', handleClickOutside)

  const pid = String(resolvedProjectId.value || '').trim()
  const uid = auth.user?._id ? String(auth.user._id) : null
  if (pid) {
    runCoachmarkOnce('equipment.list.toolbar.tip', { projectId: pid, userId: uid }, () => {
      ui.showInfo('Tip: Use Analytics to spot trends, and filters to focus on equipment with checklists, FPTs, or issues.', { duration: 10000 })
    })
  }
})
onBeforeUnmount(() => document.removeEventListener('click', handleClickOutside))

// Modal Type dropdown functions
function showModalTypeOptions() {
  showModalTypeDropdown.value = true
  highlightedModalTypeIndex.value = modalTypeOptions.value.findIndex(opt => !opt.disabled && opt.value === form.value.type)
  if (highlightedModalTypeIndex.value < 0) {
    highlightedModalTypeIndex.value = modalTypeOptions.value.findIndex(opt => !opt.disabled)
  }
}

function hideModalTypeDropdown() {
  setTimeout(() => {
    showModalTypeDropdown.value = false
    highlightedModalTypeIndex.value = -1
  }, 150)
}

function onModalTypeArrow(direction: number) {
  if (!showModalTypeDropdown.value) {
    showModalTypeOptions()
    return
  }
  const opts = modalTypeOptions.value || []
  if (!opts.length) return

  let idx = highlightedModalTypeIndex.value
  if (idx < 0) idx = opts.findIndex(o => !o.disabled)
  const start = idx

  for (let tries = 0; tries < opts.length; tries++) {
    idx = idx + direction
    if (idx < 0) idx = opts.length - 1
    if (idx >= opts.length) idx = 0
    if (!opts[idx]?.disabled) {
      highlightedModalTypeIndex.value = idx
      return
    }
    if (idx === start) break
  }
}

function chooseHighlightedModalType() {
  if (highlightedModalTypeIndex.value < 0) return
  const opt = modalTypeOptions.value[highlightedModalTypeIndex.value]
  if (!opt || opt.disabled) return
  selectModalType(opt.value)
}

function selectModalType(type: string) {
  const match = modalTypeOptions.value.find(o => !o.disabled && o.value === type)
  if (!match) return
  form.value.type = type
  hideModalTypeDropdown()
}

// Modal System dropdown functions
function showModalSystemOptions() {
  showModalSystemDropdown.value = true
  highlightedModalSystemIndex.value = modalSystemOptions.value.findIndex(opt => opt.value === form.value.system)
}

function hideModalSystemDropdown() {
  setTimeout(() => {
    showModalSystemDropdown.value = false
    highlightedModalSystemIndex.value = -1
  }, 150)
}

function onModalSystemArrow(direction: number) {
  if (!showModalSystemDropdown.value) {
    showModalSystemOptions()
    return
  }
  const newIndex = Math.max(0, Math.min(modalSystemOptions.value.length - 1, highlightedModalSystemIndex.value + direction))
  highlightedModalSystemIndex.value = newIndex
}

function chooseHighlightedModalSystem() {
  if (highlightedModalSystemIndex.value >= 0 && highlightedModalSystemIndex.value < modalSystemOptions.value.length) {
    selectModalSystem(modalSystemOptions.value[highlightedModalSystemIndex.value].value)
  }
}

function selectModalSystem(system: string) {
  form.value.system = system
  hideModalSystemDropdown()
}

// Modal Status dropdown functions
function showModalStatusOptions() {
  showModalStatusDropdown.value = true
  highlightedModalStatusIndex.value = statuses.value.findIndex(status => status === form.value.status)
}

function hideModalStatusDropdown() {
  setTimeout(() => {
    showModalStatusDropdown.value = false
    highlightedModalStatusIndex.value = -1
  }, 150)
}

function onModalStatusArrow(direction: number) {
  if (!showModalStatusDropdown.value) {
    showModalStatusOptions()
    return
  }
  const newIndex = Math.max(0, Math.min(statuses.value.length - 1, highlightedModalStatusIndex.value + direction))
  highlightedModalStatusIndex.value = newIndex
}

function chooseHighlightedModalStatus() {
  if (highlightedModalStatusIndex.value >= 0 && highlightedModalStatusIndex.value < statuses.value.length) {
    selectModalStatus(statuses.value[highlightedModalStatusIndex.value])
  }
}

function selectModalStatus(status: string) {
  form.value.status = status as any
  hideModalStatusDropdown()
}

// Modal Space dropdown functions
function showModalSpaceOptions() {
  showModalSpaceDropdown.value = true
  highlightedModalSpaceIndex.value = parentOptions.value.findIndex(opt => opt.id === (form.value as any).spaceId)
}

function hideModalSpaceDropdown() {
  setTimeout(() => {
    showModalSpaceDropdown.value = false
    highlightedModalSpaceIndex.value = -1
  }, 150)
}

function onModalSpaceArrow(direction: number) {
  if (!showModalSpaceDropdown.value) {
    showModalSpaceOptions()
    return
  }
  const newIndex = Math.max(-1, Math.min(parentOptions.value.length - 1, highlightedModalSpaceIndex.value + direction))
  highlightedModalSpaceIndex.value = newIndex
}

function chooseHighlightedModalSpace() {
  if (highlightedModalSpaceIndex.value === -1) {
    selectModalSpace('')
  } else if (highlightedModalSpaceIndex.value >= 0 && highlightedModalSpaceIndex.value < parentOptions.value.length) {
    const spaceId = parentOptions.value[highlightedModalSpaceIndex.value].id
    if (spaceId) selectModalSpace(spaceId)
  }
}

function selectModalSpace(spaceId: string) {
  (form.value as any).spaceId = spaceId
  hideModalSpaceDropdown()
}

// Counts and option lists for Type/System/Status
const preTypeFiltered = computed(() => {
  const q = search.value.trim().toLowerCase()
  const sys = systemFilter.value
  const s = statusFilter.value
  return equipment.value.filter(e => {
    if (sys && String(e.system || '').toLowerCase() !== String(sys)) return false
    if (s && e.status !== s) return false
    if (!q) return true
    const fields = [e.tag || '', e.title || '', e.type || '', e.system || ''].map(f => f.toLowerCase())
    return fields.some(f => f.includes(q))
  })
})
const typeCounts = computed<Record<string, number>>(() => {
  const m: Record<string, number> = {}
  const serverCounts = serverTypeCounts.value || {}
  // 1) prefer server-provided facet counts when they exist
  if (Object.keys(serverCounts).length) {
    for (const [k, v] of Object.entries(serverCounts)) {
      const key = String(k || '')
      if (!key) continue
      m[key] = Number(v) || 0
    }
  }
  // 2) fall back to deriving from the current server page if no server counts were returned
  if (!Object.keys(m).length && Array.isArray(serverEquipment.value) && serverEquipment.value.length) {
    for (const e of serverEquipment.value as any[]) {
      const key = String((e as any).type || '').trim()
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }
  // 3) final fallback to the in-store list (covers offline cases)
  if (!Object.keys(m).length) {
    for (const e of preTypeFiltered.value) {
      const key = String(e.type || '').trim()
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }
  m['All'] = Number(serverTotalAll.value || serverTotal.value || 0) || preTypeFiltered.value.length
  return m
})
const typeOptions = computed<Array<{ name: string; count: number }>>(() => {
  const opts: Array<{ name: string; count: number }> = []
  const counts = typeCounts.value
  const names = serverTypes.value.length
    ? serverTypes.value
    : Object.keys(counts).filter(k => k !== 'All')
  for (const name of names) {
    if (!name) continue
    const count = counts[name] || 0
    opts.push({ name, count })
  }
  // sort alphabetically
  opts.sort((a, b) => a.name.localeCompare(b.name))
  // Put All first
  return [{ name: 'All', count: counts['All'] || preTypeFiltered.value.length }, ...opts]
})
function typeCount(name: string) {
  const opt = (typeOptions.value || []).find(o => o.name === name)
  return opt ? opt.count : 0
}

const systemOptions = computed<Array<{ name: string; value: string; count: number }>>(() => {
  const opts: Array<{ name: string; value: string; count: number }> = []
  const mappingArr: Array<any> = (lists as any)?.systemOptions || []
  const seen = new Set<string>()
  const labelFor = (val: string) => {
    const valLower = String(val || '').toLowerCase()
    const found = mappingArr.find((o: any) => o && o.value !== undefined && String(o.value).toLowerCase() === valLower)
    return found ? String(found.text ?? found.value) : val
  }
  const names = serverSystems.value.length ? serverSystems.value : Object.keys(systemCounts.value).filter(k => k !== 'All')
  for (const name of names) {
    if (!name) continue
    const key = String(name).trim().toLowerCase()
    if (!key) continue
    if (seen.has(key)) continue
    seen.add(key)
    const count = systemCounts.value[key] || 0
    opts.push({ name: labelFor(name), value: key, count })
  }
  opts.sort((a, b) => a.name.localeCompare(b.name))
  return [{ name: 'All', value: 'All', count: systemCounts.value['All'] || preSystemFiltered.value.length }, ...opts]
})
const systemFilterKey = computed(() => (systemFilter.value ? String(systemFilter.value).toLowerCase() : 'All'))
const systemFilterLabel = computed(() => {
  if (!systemFilter.value) return 'All'
  const val = String(systemFilter.value).toLowerCase()
  const found = (systemOptions.value || []).find(o => o && o.value === val)
  return found ? found.name : systemFilter.value
})
function systemCount(nameOrVal: string) {
  if (nameOrVal === 'All') return systemCounts.value['All'] || preSystemFiltered.value.length
  const val = String(nameOrVal).toLowerCase()
  return systemCounts.value[val] || 0
}

const preStatusFiltered = computed(() => {
  const q = search.value.trim().toLowerCase()
  const t = typeFilter.value
  const sys = systemFilter.value
  return equipment.value.filter(e => {
    if (t && e.type !== t) return false
    if (sys && String(e.system || '').toLowerCase() !== String(sys)) return false
    if (!q) return true
    const fields = [e.tag || '', e.title || '', e.type || '', e.system || ''].map(f => f.toLowerCase())
    return fields.some(f => f.includes(q))
  })
})
const statusCounts = computed<Record<string, number>>(() => {
  const m: Record<string, number> = {}
  const serverCounts = serverStatusCounts.value || {}
  if (Object.keys(serverCounts).length) {
    for (const [k, v] of Object.entries(serverCounts)) {
      const key = String(k || '').trim()
      if (!key) continue
      m[key] = Number(v) || 0
    }
  }
  if (!Object.keys(m).length && Array.isArray(serverEquipment.value) && serverEquipment.value.length) {
    for (const e of serverEquipment.value as any[]) {
      const key = String((e as any).status || '').trim()
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }
  if (!Object.keys(m).length) {
    for (const e of preStatusFiltered.value) {
      const key = String(e.status || '').trim()
      if (!key) continue
      m[key] = (m[key] || 0) + 1
    }
  }

  // Derive "All" from facet totals when available.
  // This avoids showing 0 for All when server-provided per-status counts are non-zero.
  const facetSum = Object.entries(m)
    .filter(([k]) => k !== 'All')
    .reduce((acc, [, v]) => acc + (Number(v) || 0), 0)
  if (facetSum > 0) {
    m['All'] = facetSum
  } else {
    m['All'] = Number(serverTotalAll.value || serverTotal.value || 0) || preStatusFiltered.value.length
  }
  return m
})
const statusOptions = computed<Array<{ name: string; count: number }>>(() => {
  const opts: Array<{ name: string; count: number }> = []
  const counts = statusCounts.value
  const names = serverStatuses.value.length ? serverStatuses.value : Object.keys(counts).filter(k => k !== 'All')
  for (const name of names) {
    if (!name) continue
    const count = counts[name] || 0
    opts.push({ name, count })
  }
  // Sort by our known statuses order if present, else alpha
  const order = statuses.value.slice()
  opts.sort((a, b) => {
    const ia = order.indexOf(a.name)
    const ib = order.indexOf(b.name)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.name.localeCompare(b.name)
  })
  return [{ name: 'All', count: counts['All'] || preStatusFiltered.value.length }, ...opts]
})
function statusCount(name: string) {
  const opt = (statusOptions.value || []).find(o => o.name === name)
  return opt ? opt.count : 0
}
function statusDotClassEquipment(s: string) {
  const key = String(s || '').toLowerCase()
  if (key === 'ordered') return 'bg-sky-500'
  if (key === 'shipped') return 'bg-indigo-500'
  if (key === 'in storage') return 'bg-amber-500'
  if (key === 'installed') return 'bg-emerald-500'
  if (key === 'tested') return 'bg-cyan-500'
  if (key === 'operational') return 'bg-green-500'
  if (key === 'not started') return 'bg-gray-500'
  return 'bg-white/30'
}
function statusBadgeClassEquipment(s: string) {
  if (!s || s === 'All') return 'bg-white/10 text-white/80'
  const key = String(s || '').toLowerCase()
  if (key === 'ordered') return 'bg-sky-500 text-white'
  if (key === 'shipped') return 'bg-indigo-500 text-white'
  if (key === 'in storage') return 'bg-amber-500 text-black'
  if (key === 'installed') return 'bg-emerald-500 text-white'
  if (key === 'tested') return 'bg-cyan-500 text-black'
  if (key === 'operational') return 'bg-green-600 text-white'
  if (key === 'not started') return 'bg-gray-500 text-white'
  return 'bg-white/10 text-white/80'
}

// pagination state
const page = ref(1)
// derive default page size from user profile preference, then project settings with a fallback of 10
const defaultPageSize = computed(() => {
  const fallback = 10
  try {
    const pval = auth && auth.user && auth.user.contact && auth.user.contact.perPage
    if (typeof pval === 'number' && !isNaN(pval)) return Math.max(1, Number(pval))
  } catch (e) { /* ignore */ }

  const p: any = projectStore.currentProject as any
  if (!p) return fallback
  const numericCandidates = [p.equipmentPageSize, p.listPageSize, p.pageSize, p.defaultPageSize]
  const foundNum = numericCandidates.find((v: any) => typeof v === 'number' && !isNaN(v))
  if (foundNum !== undefined) return Math.max(1, Number(foundNum))
  const foundStr = numericCandidates.find((v: any) => typeof v === 'string' && /^\d+$/.test(v))
  if (foundStr !== undefined) return Math.max(1, parseInt(foundStr as string, 10))
  const settings = p?.settings
  if (Array.isArray(settings)) {
    const entry = settings.find((s: any) => typeof s === 'string' && /equipmentPageSize\s*[:=]\s*\d+/.test(s))
    if (entry) {
      const m = String(entry).match(/(\d+)/)
      if (m) return Math.max(1, parseInt(m[1], 10))
    }
    const entry2 = settings.find((s: any) => typeof s === 'string' && /listPageSize\s*[:=]\s*\d+/.test(s))
    if (entry2) {
      const m = String(entry2).match(/(\d+)/)
      if (m) return Math.max(1, parseInt(m[1], 10))
    }
  } else if (settings && typeof settings === 'object') {
    const n = (settings as any).equipmentPageSize || (settings as any).listPageSize
    if (n && !isNaN(Number(n))) return Math.max(1, Number(n))
  }
  return fallback
})
const pageSize = ref(defaultPageSize.value)
const pageSizes = [10, 20, 50, 100]

// Persist per-page (equipment) page size preference for the current session
const pageSizeStorageKey = computed(() => `equipmentPageSize:${projectStore.currentProjectId || 'global'}`)
function loadPageSizePref() {
  try {
    const raw = sessionStorage.getItem(pageSizeStorageKey.value)
    if (!raw) {
      try {
        const p = auth && auth.user && auth.user.contact && auth.user.contact.perPage
        const allowed = [10,20,50,100]
        if (typeof p === 'number' && allowed.includes(p)) {
          pageSize.value = p
        }
      } catch (e) { /* ignore */ }
      return
    }
    const n = parseInt(raw, 10)
    if ([10,20,50,100].includes(n)) pageSize.value = n
  } catch (e) { /* ignore sessionStorage read errors */ }
}
function persistPageSizePref() { try { sessionStorage.setItem(pageSizeStorageKey.value, String(pageSize.value)) } catch (e) { /* ignore sessionStorage write errors */ } }
watch(pageSizeStorageKey, () => loadPageSizePref(), { immediate: true })
watch(pageSize, () => persistPageSizePref())
const totalFiltered = computed(() => Number(serverTotal.value || 0) || filtered.value.length)
const totalPages = computed(() => Math.max(1, Math.ceil((totalFiltered.value || 0) / pageSize.value)))
const paged = computed(() => {
  const list = sorted.value || []
  const total = Number(serverTotal.value || 0)
  const pageLen = Array.isArray(serverEquipment.value) ? serverEquipment.value.length : 0
  // If server returned a paged result (total larger than page length), return server page as-is
  if (total > pageLen) return list
  const start = (page.value - 1) * pageSize.value
  const end = start + pageSize.value
  return list.slice(start, end)
})

const autoTagEquipmentItems = computed(() => {
  const list: any[] = Array.isArray(paged.value) ? paged.value : []
  return list
    .map((e: any) => {
      const id = String(e?.id || e?._id || '').trim()
      if (!id) return null
      const title = String(e?.tag || e?.title || '').trim() || id
      const subtitle = [e?.type, e?.status].filter(Boolean).join(' • ')
      const existing = Array.isArray(e?.tags) ? e.tags : []
      const entity = {
        tag: String(e?.tag || '').trim(),
        title: String(e?.title || '').trim(),
        type: String(e?.type || '').trim(),
        system: String(e?.system || '').trim(),
        status: String(e?.status || '').trim(),
        description: String(e?.description || '').trim(),
        attributes: Array.isArray(e?.attributes) ? e.attributes : (e?.attributes && typeof e.attributes === 'object' ? e.attributes : {}),
      }
      return { id, title, subtitle, existingTags: existing, entity }
    })
    .filter(Boolean) as any
})

async function applyEquipmentTags(id: string, tags: string[]) {
  await equipmentStore.updateFields(id, { tags })
}

const displayTotal = computed(() => Number(serverTotalAll.value || serverTotal.value || 0))
const startItem = computed(() => totalFiltered.value ? (page.value - 1) * pageSize.value + 1 : 0)
const endItem = computed(() => Math.min(totalFiltered.value, page.value * pageSize.value))
function prevPage() { if (page.value > 1) page.value-- }
function nextPage() { if (page.value < totalPages.value) page.value++ }

function openCreate() {
  editing.value = false
  form.value = { tag: '', title: '', type: '', system: '', status: 'Not Started', description: '', projectId: projectStore.currentProjectId || '' }
  modalOpen.value = true
}

function openEdit(e: Equipment) {
  editing.value = true
  form.value = { ...e, id: e.id || (e as any)._id }
  modalOpen.value = true
}

function closeModal() { 
  modalOpen.value = false
  // Reset dropdown states
  showModalTypeDropdown.value = false
  showModalSystemDropdown.value = false
  showModalStatusDropdown.value = false
  showModalSpaceDropdown.value = false
  highlightedModalTypeIndex.value = -1
  highlightedModalSystemIndex.value = -1
  highlightedModalStatusIndex.value = -1
  highlightedModalSpaceIndex.value = -1
}

async function save() {
  try {
    if (!form.value.title || !form.value.tag || !form.value.type) throw new Error('Tag, Title and Type are required')
    const projectId = String(form.value.projectId || projectStore.currentProjectId || '')
    if (!form.value.projectId) form.value.projectId = projectId
    if (editing.value && form.value.id) {
      await equipmentStore.update(form.value as Equipment & { id: string })
      if (projectId) await fetchEquipmentPage(projectId)
      ui.showSuccess('Equipment updated')
    } else {
      await equipmentStore.create(form.value as Equipment)
      if (page.value !== 1) page.value = 1
      if (projectId) await fetchEquipmentPage(projectId)
      ui.showSuccess('Equipment created')
    }
    closeModal()
  } catch (e: any) {
    // You can hook into a toast here if desired
    console.error(e)
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to save equipment')
  }
}

async function confirmRemove(e: Equipment) {
  if (!e.id) e.id = (e as any)._id
  if (!e.id) return
  await new Promise(r => setTimeout(r))
  const confirmed = await inlineConfirm({
    title: 'Delete equipment',
    message: `Delete "${e.title || e.tag || 'this equipment'}"? This cannot be undone.`,
    confirmText: 'Delete',
    cancelText: 'Cancel',
    variant: 'danger'
  })
  if (!confirmed) return
  await equipmentStore.remove(String(e.id))
  ui.showSuccess('Equipment deleted')
  // Refetch the current page so the deleted row disappears from the paginated
  // view — the view renders serverEquipment, which is populated by the fetch,
  // not the store's items array.
  const pid = String(projectStore.currentProjectId || '')
  if (pid) await fetchEquipmentPage(pid)
}

watch(() => projectStore.currentProjectId, async (id) => {
  if (!id) return
  // Clear stale lists when switching projects
  serverEquipment.value = []
  serverTotal.value = 0
  serverFetchedOnce.value = false
  equipmentStore.items = []
  // Clear analytics so it refreshes per-project
  equipmentAnalytics.value = null
  analyticsForProjectId.value = ''
  // load spaces for dropdown and names
  await spacesStore.fetchByProject(String(id))
  // fetch paged equipment from server for list view
  pageSize.value = defaultPageSize.value
  page.value = 1
  fetchEquipmentPage(String(id)).catch(() => {})
  if (showAnalytics.value) fetchEquipmentAnalytics(String(id)).catch(() => {})
}, { immediate: true })

// reset pagination when page size changes
watch(pageSize, () => {
  page.value = 1
})

function toggleAnalytics() {
  showAnalytics.value = !showAnalytics.value
  try { sessionStorage.setItem('equipmentListCharts:open', showAnalytics.value ? 'true' : 'false') } catch (e) { /* ignore */ }
}

async function fetchEquipmentAnalytics(projectId?: string) {
  const pid = String(projectId || projectStore.currentProjectId || '')
  if (!pid) return
  if (analyticsForProjectId.value === pid && equipmentAnalytics.value) return
  analyticsLoading.value = true
  try {
    const res = await http.get('/api/equipment/analytics', { params: { projectId: pid } })
    equipmentAnalytics.value = (res && res.data) ? res.data : null
    analyticsForProjectId.value = pid
  } catch (e: any) {
    analyticsForProjectId.value = pid
    equipmentAnalytics.value = null
    ui.showError(e?.response?.data?.error || 'Failed to load equipment analytics')
  } finally {
    analyticsLoading.value = false
  }
}

watch(showAnalytics, (open) => {
  if (!open) return
  fetchEquipmentAnalytics().catch(() => {})
})

function nextDuplicateTag(tag: string): string {
  const s = String(tag || '').trim()
  if (!s) return ''
  const m = s.match(/^(.*?)-(\d+)$/)
  const base = m ? m[1] : s
  let n = m ? (isFinite(parseInt(m[2], 10)) ? parseInt(m[2], 10) + 1 : 1) : 1
  const existing = new Set((equipment.value || []).map(it => String(it?.tag || '').trim()).filter(Boolean))
  let candidate = `${base}-${n}`
  while (existing.has(candidate)) { n += 1; candidate = `${base}-${n}` }
  return candidate
}

async function duplicateEquipment(e: Equipment) {
  try {
    const srcId = String(e.id || (e as any)._id || '')
    const projectId = String((e as any).projectId || projectStore.currentProjectId || '')
    if (!projectId || !srcId) { ui.showError('Missing project or item'); return }
    const newTag = nextDuplicateTag(String(e.tag || ''))
    let created: any = null
    // Prefer server-side duplication; if not available, fallback locally
    const hasStoreDuplicate = typeof (equipmentStore as any).duplicate === 'function'
    if (hasStoreDuplicate) {
      created = await (equipmentStore as any).duplicate(srcId, { tag: newTag })
    } else {
      // Local fallback: fetch full record, deep-copy, and create
      let src: any = (equipmentStore as any).byId?.[srcId]
      if (!src) src = await equipmentStore.fetchOne(srcId)
      if (!src) throw new Error('Source equipment not found')
      // build payload by shallow-copying src and removing internal fields we don't want to copy
      const payloadObj = { ...src }
      delete payloadObj._id
      delete payloadObj.id
      delete payloadObj.number
      delete payloadObj.createdAt
      delete payloadObj.updatedAt
      delete payloadObj.history
      const payload: any = {
        ...payloadObj,
        tag: newTag,
        projectId: src.projectId,
        spaceId: src.spaceId || undefined,
        components: Array.isArray(src.components) ? src.components.map((c: any) => ({ ...c })) : undefined,
        photos: (src as any).photos ? (src as any).photos.map((p: any) => ({ ...p })) : undefined,
        images: Array.isArray(src.images) ? src.images.map((p: any) => ({ ...p })) : undefined,
        attachments: Array.isArray(src.attachments) ? src.attachments.map((a: any) => ({ ...a })) : undefined,
        checklists: (src as any).checklists ? JSON.parse(JSON.stringify((src as any).checklists)) : undefined,
        functionalTests: (src as any).functionalTests ? JSON.parse(JSON.stringify((src as any).functionalTests)) : undefined,
        issues: undefined,
        metadata: src.metadata ? JSON.parse(JSON.stringify(src.metadata)) : undefined,
        attributes: src.attributes ? JSON.parse(JSON.stringify(src.attributes)) : undefined,
      }
      created = await equipmentStore.create(payload as Equipment)
    }
    if (created) ui.showSuccess(`Duplicated as ${created.tag}`)
    // Refetch so the duplicated row shows up in the current page.
    const pid = String(projectStore.currentProjectId || '')
    if (pid) await fetchEquipmentPage(pid)
  } catch (err: any) {
    ui.showError(err?.response?.data?.error || err?.message || 'Failed to duplicate')
  }
}

// Upload equipment logic
const showUploadDialog = ref(false)
const uploadParsing = ref(false)
const uploadFileName = ref('')
const uploadError = ref('')
type UploadRow = {
  tag: string
  type: string
  title: string
  system?: string
  status?: string
  space?: string
  description?: string
  responsible?: string
  tags?: string
  orderdate?: string
  installationdate?: string
  balancedate?: string
  testdate?: string
  attributes?: string
  components?: string
  checklists?: string
  functionaltests?: string
}
const uploadRows = ref<UploadRow[]>([])

function normalizeHeader(h: any): string { return String(h || '').trim().toLowerCase() }

function onUploadFileChange(e: Event) {
  uploadError.value = ''
  uploadRows.value = []
  const input = e.target as HTMLInputElement
  const file = input?.files?.[0]
  if (!file) return
  uploadFileName.value = file.name
  uploadParsing.value = true
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const data = reader.result as ArrayBuffer
      const wb = XLSX.read(data, { type: 'array' })

      const sheetNames = Array.isArray(wb.SheetNames) ? wb.SheetNames : []
      const sheetByLower = new Map<string, string>()
      for (const name of sheetNames) sheetByLower.set(String(name || '').trim().toLowerCase(), name)

      const equipmentSheetName = sheetByLower.get('equipment')
      const hasMultiSheet = Boolean(equipmentSheetName)

      const readSheetRows = (sheetName?: string) => {
        if (!sheetName) return [] as any[]
        const s = wb.Sheets[sheetName]
        if (!s) return [] as any[]
        return XLSX.utils.sheet_to_json(s, { defval: '' }) as any[]
      }

      const rows: UploadRow[] = []

      if (hasMultiSheet) {
        const equipJson = readSheetRows(equipmentSheetName)

        const attrsJson = readSheetRows(sheetByLower.get('attributes'))
        const compsJson = readSheetRows(sheetByLower.get('components'))
        const compAttrsJson = readSheetRows(sheetByLower.get('componentattributes'))
        const checklistJson = readSheetRows(
          sheetByLower.get('checklists') ||
          sheetByLower.get('checklist') ||
          sheetByLower.get('checklistquestions') ||
          sheetByLower.get('checklistquestion'),
        )
        const fptJson = readSheetRows(
          sheetByLower.get('functionaltests') ||
          sheetByLower.get('functionaltest'),
        )
        const fptTableJson = readSheetRows(
          sheetByLower.get('functionaltesttable') ||
          sheetByLower.get('functionaltesttables'),
        )
        const fptStepsJson = readSheetRows(
          sheetByLower.get('functionalteststeps') ||
          sheetByLower.get('fptsteps'),
        )
        const fptColsJson = readSheetRows(
          sheetByLower.get('functionaltesttablecolumns') ||
          sheetByLower.get('fpttablecolumns'),
        )
        const fptCellsJson = readSheetRows(
          sheetByLower.get('functionaltesttablecells') ||
          sheetByLower.get('fpttablecells'),
        )

        const tagKey = (t: any) => String(t || '').trim().toLowerCase()

        // Attributes -> { tagLower: [{key,value}, ...] }
        const attributesByTag = new Map<string, Array<{ key: string; value: any }>>()
        for (const obj of attrsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const key = String(m['key'] || '').trim()
          const value = m['value']
          if (!t || !key) continue
          const list = attributesByTag.get(t) || []
          list.push({ key, value: value ?? '' })
          attributesByTag.set(t, list)
        }

        // Components + ComponentAttributes
        const componentMetaByTag = new Map<string, Array<any>>()
        const componentAttrsByTag = new Map<string, Map<number, Array<{ key: string; value: any }>>>()

        const parseKvLines = (raw: any) => {
          const s = String(raw ?? '').trim()
          if (!s) return [] as Array<{ key: string; value: any }>
          const lines = s.split(/\r?\n/).map((x) => String(x || '').trim()).filter(Boolean)
          const out: Array<{ key: string; value: any }> = []
          for (const line of lines) {
            const i = line.indexOf(':')
            if (i <= 0) continue
            const key = line.slice(0, i).trim()
            const value = line.slice(i + 1).trim()
            if (!key) continue
            out.push({ key, value })
          }
          return out
        }

        for (const obj of compsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          if (!t) continue
          const idx = Number(m['componentindex'] ?? m['index'] ?? '')
          const attrsFromComponentCell = parseKvLines(m['attributes'])
          const comp = {
            __index: Number.isFinite(idx) ? idx : null,
            tag: String(m['componenttag'] || m['tag'] || '').trim(),
            type: String(m['type'] || '').trim(),
            title: String(m['title'] || '').trim(),
            status: String(m['status'] || '').trim(),
            notes: String(m['notes'] || '').trim(),
            __attrs: attrsFromComponentCell,
            attributes: {},
          }
          const list = componentMetaByTag.get(t) || []
          list.push(comp)
          componentMetaByTag.set(t, list)
        }

        for (const obj of compAttrsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = Number(m['componentindex'] ?? m['index'] ?? '')
          const key = String(m['key'] || '').trim()
          const value = m['value']
          if (!t || !Number.isFinite(idx) || !key) continue
          if (!componentAttrsByTag.has(t)) componentAttrsByTag.set(t, new Map())
          const per = componentAttrsByTag.get(t)!
          const list = per.get(idx) || []
          list.push({ key, value: value ?? '' })
          per.set(idx, list)
        }

        const buildComponentsForTag = (tLower: string) => {
          const list = (componentMetaByTag.get(tLower) || []).slice()
          // sort by provided index if present, otherwise preserve order
          list.sort((a: any, b: any) => {
            const ai = a.__index
            const bi = b.__index
            if (ai === null && bi === null) return 0
            if (ai === null) return 1
            if (bi === null) return -1
            return ai - bi
          })
          const attrsMap = componentAttrsByTag.get(tLower) || new Map()
          return list.map((c: any, ordinal: number) => {
            const idx = (c.__index !== null && Number.isFinite(c.__index)) ? c.__index : ordinal
            const attrsList = ([] as Array<{ key: string; value: any }>).concat(c.__attrs || [], attrsMap.get(idx) || [])
            const attrsObj: Record<string, any> = {}
            for (const it of attrsList) {
              const k = String(it.key || '').trim()
              if (!k) continue
              attrsObj[k] = it.value
            }
            const out: any = { ...c }
            delete out.__index
            delete out.__attrs
            out.attributes = attrsObj
            return out
          })
        }

        // Checklists -> sections/questions
        const checklistRowsByTag = new Map<string, any[]>()
        for (const obj of checklistJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          if (!t) continue
          const list = checklistRowsByTag.get(t) || []
          list.push(m)
          checklistRowsByTag.set(t, list)
        }
        const buildChecklistsForTag = (tLower: string) => {
          const list = checklistRowsByTag.get(tLower) || []
          const sectionMap = new Map<number, any>()
          const toNum = (v: any) => {
            const n = Number(v)
            return Number.isFinite(n) ? n : null
          }
          const parseIds = (raw: any) => {
            const s = String(raw || '').trim()
            if (!s) return []
            return s.split(',').map(x => String(x || '').trim()).filter(Boolean)
          }

          const splitPipeRow = (line: string) => String(line || '').split('|').map((x) => String(x ?? '').trim())
          const decodeCell = (v: any) => String(v ?? '').replace(/\\n/g, '\n').replace(/¦/g, '|').trim()
          const parseQuestionsPipeTable = (raw: any) => {
            const s = String(raw ?? '').trim()
            if (!s) return [] as Array<Record<string, string>>
            const lines = s.split(/\r?\n/).map((x) => String(x || '').trim()).filter(Boolean)
            if (!lines.length) return []
            const header = lines[0]
            if (!header.includes('|')) return []
            const headerSegs = splitPipeRow(header)
            const first = (headerSegs[0] || '').trim().toLowerCase()
            if (!(first === '#' || first === 'no' || first === 'no.' || first === 'row' || first === 'index')) return []

            const headerCols = headerSegs.slice(1).map((h, idx) => {
              const rawHeader = decodeCell(h)
              const m = rawHeader.match(/^(.*)\[([^\]]+)\]\s*$/)
              const name = (m ? String(m[1] || '').trim() : rawHeader.trim())
              const key = (m ? String(m[2] || '').trim() : '')
              let derivedKey = key
              if (!derivedKey) {
                derivedKey = String(name || `col_${idx + 1}`)
                  .trim()
                  .toLowerCase()
                  .replace(/\s+/g, '_')
                  .replace(/[^a-z0-9_]/g, '')
                if (!derivedKey) derivedKey = `col_${idx + 1}`
              }
              return { key: derivedKey, name: name || derivedKey, columnIndex: idx }
            }).filter((c) => c.key)

            const out: Array<Record<string, string>> = []
            for (let li = 1; li < lines.length; li++) {
              const segs = splitPipeRow(lines[li])
              if (!segs.length) continue
              const obj: Record<string, string> = {}
              for (let ci = 0; ci < headerCols.length; ci++) {
                const col = headerCols[ci]
                obj[col.key] = decodeCell(segs[ci + 1] ?? '')
              }
              out.push(obj)
            }
            return out
          }

          for (const m of list) {
            const checklistIndex = toNum(m['checklistindex'] ?? m['sectionindex']) ?? 0
            if (!sectionMap.has(checklistIndex)) {
              sectionMap.set(checklistIndex, {
                number: (m['checklistnumber'] ?? m['sectionnumber']) === '' ? null : (toNum(m['checklistnumber'] ?? m['sectionnumber']) ?? (m['checklistnumber'] ?? m['sectionnumber'])),
                title: String(((m['checklisttitle'] ?? m['sectiontitle']) || '')).trim(),
                type: String(((m['checklisttype'] ?? m['sectiontype']) || '')).trim(),
                system: String(((m['checklistsystem'] ?? m['sectionsystem']) || '')).trim(),
                responsible: String(((m['checklistresponsible'] ?? m['sectionresponsible']) || '')).trim(),
                notes: '',
                questions: [],
              })
            }
            const sec = sectionMap.get(checklistIndex)

            // New consolidated format: one row per checklist with a pipe-table in Questions.
            if (Object.prototype.hasOwnProperty.call(m, 'questions') && String(m['questions'] ?? '').trim()) {
              const qrows = parseQuestionsPipeTable(m['questions'])
              for (const qr of qrows) {
                const qText = String(qr['question_text'] ?? qr['question'] ?? qr['questiontext'] ?? '').trim()
                const qNumRaw = (qr['number'] ?? qr['questionnumber'] ?? '')
                const qNumText = String(qNumRaw ?? '').trim()
                const answerText = String(qr['answer'] ?? '').trim()
                const notesText = String(qr['notes'] ?? '').trim()
                const cxText = String(qr['cx_answer'] ?? qr['cxanswer'] ?? '').trim()
                const oprText = String(qr['opritemids'] ?? qr['opr_item_ids'] ?? qr['opritemids'] ?? '').trim()
                if (!qText && !qNumText && !answerText && !notesText && !cxText && !oprText) continue
                sec.questions.push({
                  __index: sec.questions.length,
                  number: qNumText === '' ? null : (toNum(qNumText) ?? qNumText),
                  question_text: qText,
                  answer: answerText || null,
                  notes: notesText || null,
                  cx_answer: cxText || null,
                  oprItemIds: parseIds(oprText),
                })
              }
              continue
            }

            // Old format: one row per question.
            const qText = String(m['questiontext'] || '').trim()
            const qNumVal = (m['questionnumber'] ?? '')
            const qNumText = String(qNumVal ?? '').trim()
            const ansText = String(m['answer'] || '').trim()
            const notesText = String(m['notes'] || '').trim()
            const cxText = String(m['cx_answer'] || '').trim()
            const oprText = String(m['opritemids'] || '').trim()
            const qIndex = toNum(m['questionindex'])
            const hasQuestionData = (
              qText || qNumText || ansText || notesText || cxText || oprText ||
              qIndex !== null || Object.prototype.hasOwnProperty.call(m, 'questionindex')
            )
            if (!hasQuestionData) continue
            sec.questions.push({
              __index: qIndex ?? (sec.questions.length),
              number: qNumText === '' ? null : (toNum(qNumText) ?? qNumVal),
              question_text: qText,
              answer: ansText || null,
              notes: notesText || null,
              cx_answer: cxText || null,
              oprItemIds: parseIds(oprText),
            })
          }
          const sections = Array.from(sectionMap.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([, sec]) => {
              sec.questions = (sec.questions || []).slice().sort((a: any, b: any) => (a.__index ?? 0) - (b.__index ?? 0)).map((q: any) => {
                const out = { ...q }
                delete out.__index
                return out
              })
              return sec
            })
          return sections
        }

        // FunctionalTests + steps + table
        const fptByTag = new Map<string, Map<number, any>>()
        const ensureFpt = (tLower: string, idx: number) => {
          if (!fptByTag.has(tLower)) fptByTag.set(tLower, new Map())
          const m = fptByTag.get(tLower)!
          if (!m.has(idx)) m.set(idx, { __index: idx, rows: [], table: { columns: [], rows: [] } })
          return m.get(idx)!
        }
        const parseIds = (raw: any) => {
          const s = String(raw || '').trim()
          if (!s) return []
          return s.split(',').map(x => String(x || '').trim()).filter(Boolean)
        }
        const parseResultLines = (raw: any) => {
          const s = String(raw ?? '').trim()
          if (!s) return [] as any[]
          const lines = s.split(/\r?\n/).map((x) => String(x || '').trim()).filter(Boolean)
          const out: Array<{ rowIndex: number | null; columnIndex: number | null; columnKey: string; columnName: string; value: string }> = []
          const toKey = (k: string) => String(k || '').trim().toLowerCase()

          const splitPipeRow = (line: string) => String(line || '').split('|').map((x) => String(x ?? '').trim())
          const decodeCell = (v: any) => String(v ?? '').replace(/\\n/g, '\n').replace(/¦/g, '|').trim()

          // New format (export):
          //   # | Column Name [columnKey] | Another [anotherKey]
          //   1 | value | value
          //   2 | ...
          const looksLikePipeTable = (() => {
            if (!lines.length) return false
            const header = lines[0]
            if (!header.includes('|')) return false
            if (/\brow\s*index\s*:/i.test(header) || /\browindex\s*:/i.test(header) || /\bcolumn\s*key\s*:/i.test(header) || /\bcolumnkey\s*:/i.test(header) || /\bvalue\s*:/i.test(header)) return false
            const segs = splitPipeRow(header)
            const first = (segs[0] || '').toLowerCase()
            return (first === '#' || first === 'no' || first === 'no.' || first === 'row' || first === 'index') && segs.length >= 2
          })()

          if (looksLikePipeTable) {
            const headerSegs = splitPipeRow(lines[0])
            const headerCols = headerSegs.slice(1).map((h, idx) => {
              const rawHeader = decodeCell(h)
              const m = rawHeader.match(/^(.*)\[([^\]]+)\]\s*$/)
              const name = (m ? String(m[1] || '').trim() : rawHeader.trim())
              const key = (m ? String(m[2] || '').trim() : '')

              let derivedKey = key
              if (!derivedKey) {
                derivedKey = String(name || `col_${idx + 1}`)
                  .trim()
                  .toLowerCase()
                  .replace(/\s+/g, '_')
                  .replace(/[^a-z0-9_]/g, '')
                if (!derivedKey) derivedKey = `col_${idx + 1}`
              }

              return { columnIndex: idx, columnKey: derivedKey, columnName: name || derivedKey }
            }).filter((c) => c.columnKey)

            for (let li = 1; li < lines.length; li++) {
              const segs = splitPipeRow(lines[li])
              if (!segs.length) continue
              const rowNo = toNum(segs[0])
              const rowIndex = (rowNo !== null && rowNo > 0) ? (rowNo - 1) : (li - 1)
              for (let ci = 0; ci < headerCols.length; ci++) {
                const col = headerCols[ci]
                const rawVal = segs[ci + 1] ?? ''
                out.push({
                  rowIndex,
                  columnIndex: col.columnIndex,
                  columnKey: col.columnKey,
                  columnName: col.columnName,
                  value: decodeCell(rawVal),
                })
              }
            }

            return out
          }

          for (const line of lines) {
            const segs = line.includes('|')
              ? line.split('|')
              : (line.includes(';') ? line.split(';') : line.split(','))
            const kv: Record<string, string> = {}
            for (const seg of segs) {
              const part = String(seg || '').trim()
              if (!part) continue
              const i = part.indexOf(':')
              if (i <= 0) continue
              const k = toKey(part.slice(0, i))
              const v = part.slice(i + 1).trim()
              if (!k) continue
              kv[k] = v
            }
            const rowIndex = toNum(kv['rowindex'])
            const columnIndex = toNum(kv['columnindex'])
            const columnKey = String(kv['columnkey'] || '').trim()
            if (!columnKey) continue
            const columnName = String(kv['columnname'] || '').replace(/¦/g, '|').trim()
            const value = String(kv['value'] ?? '').replace(/\\n/g, '\n').replace(/¦/g, '|').trim()
            out.push({ rowIndex, columnIndex, columnKey, columnName, value })
          }
          return out
        }
        const toNum = (v: any) => {
          const n = Number(v)
          return Number.isFinite(n) ? n : null
        }
        for (const obj of fptJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = toNum(m['functionaltestindex'] ?? m['testindex'])
          if (!t || idx === null) continue
          const tdoc = ensureFpt(t, idx)
          const nraw = (m['functionaltestnumber'] ?? m['testnumber'])
          tdoc.number = nraw === '' ? null : (toNum(nraw) ?? nraw)
          if (m['kind']) tdoc.kind = String(m['kind'] || '').trim()
          tdoc.name = String(m['name'] || '').trim()
          const pass = String(m['pass'] || '').trim().toLowerCase()
          tdoc.pass = pass === 'pass' ? true : (pass === 'fail' ? false : null)
          tdoc.notes = String(m['notes'] || '').trim()
          tdoc.description = String(m['description'] || '').trim()
          tdoc.oprItemIds = parseIds(m['opritemids'])

          // Consolidated format: FunctionalTests sheet includes steps inline.
          const hasInlineSteps = (
            Object.prototype.hasOwnProperty.call(m, 'stepindex') ||
            Object.prototype.hasOwnProperty.call(m, 'step') ||
            Object.prototype.hasOwnProperty.call(m, 'expected') ||
            Object.prototype.hasOwnProperty.call(m, 'actual')
          )
          if (hasInlineSteps) {
            const stepIndex = toNum(m['stepindex'])
            const step = String(m['step'] || '').trim()
            const expected = String(m['expected'] || '').trim()
            const actual = String(m['actual'] || '').trim()
            const rowPassRaw = String(m['rowpass'] || '').trim().toLowerCase()
            const rowPass = rowPassRaw === 'pass' ? true : (rowPassRaw === 'fail' ? false : undefined)
            const rowNotes = String(m['rownotes'] || '').trim()
            // Only add a step row if it has an index (exported) or any content.
            if (stepIndex !== null || step || expected || actual) {
              const row: any = { __index: stepIndex ?? tdoc.rows.length, step, expected, actual }
              if (rowPass !== undefined) row.pass = rowPass
              if (rowNotes) row.notes = rowNotes
              tdoc.rows.push(row)
            }
          }

          // Consolidated format: FunctionalTests.results contains table cells.
          if (Object.prototype.hasOwnProperty.call(m, 'results')) {
            const cells = parseResultLines(m['results'])
            if (cells.length) {
              if (!tdoc.table || typeof tdoc.table !== 'object') tdoc.table = { columns: [], rows: [] }
              if (!Array.isArray(tdoc.table.columns)) tdoc.table.columns = []
              if (!Array.isArray(tdoc.table.rows)) tdoc.table.rows = []

              for (const cell of cells) {
                const rowIndex = cell.rowIndex
                const colKey = String(cell.columnKey || '').trim()
                if (rowIndex === null || !colKey) continue

                const existing = (tdoc.table.columns || []).find((c: any) => String(c?.key || '') === colKey)
                if (!existing) {
                  tdoc.table.columns.push({ __index: cell.columnIndex ?? tdoc.table.columns.length, key: colKey, name: cell.columnName || '' })
                } else {
                  if (!existing.name && cell.columnName) existing.name = cell.columnName
                  if (existing.__index === undefined && cell.columnIndex !== null) existing.__index = cell.columnIndex
                }

                while ((tdoc.table.rows || []).length <= rowIndex) tdoc.table.rows.push({})
                tdoc.table.rows[rowIndex][colKey] = cell.value
              }
            }
          }
        }

        // Consolidated format: FunctionalTestTable sheet contains table columns + cell values.
        for (const obj of fptTableJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = toNum(m['functionaltestindex'] ?? m['testindex'])
          const rowIndex = toNum(m['rowindex'])
          const columnIndex = toNum(m['columnindex'] ?? m['colindex'])
          const colKey = String(((m['columnkey'] ?? m['colkey']) || '')).trim()
          const colName = String(m['columnname'] ?? m['name'] ?? '').trim()
          const value = String(m['value'] ?? '').trim()
          if (!t || idx === null || rowIndex === null || !colKey) continue
          const tdoc = ensureFpt(t, idx)
          if (!tdoc.table || typeof tdoc.table !== 'object') tdoc.table = { columns: [], rows: [] }
          if (!Array.isArray(tdoc.table.columns)) tdoc.table.columns = []
          if (!Array.isArray(tdoc.table.rows)) tdoc.table.rows = []

          // Ensure column exists.
          const existing = (tdoc.table.columns || []).find((c: any) => String(c?.key || '') === colKey)
          if (!existing) {
            tdoc.table.columns.push({ __index: columnIndex ?? tdoc.table.columns.length, key: colKey, name: colName })
          } else {
            if (!existing.name && colName) existing.name = colName
            if (existing.__index === undefined && columnIndex !== null) existing.__index = columnIndex
          }

          // Ensure row exists.
          while ((tdoc.table.rows || []).length <= rowIndex) tdoc.table.rows.push({})
          tdoc.table.rows[rowIndex][colKey] = value
        }

        for (const obj of fptStepsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = toNum(m['functionaltestindex'] ?? m['testindex'])
          const stepIndex = toNum(m['stepindex'])
          if (!t || idx === null || stepIndex === null) continue
          const tdoc = ensureFpt(t, idx)
          tdoc.rows.push({ __index: stepIndex, step: String(m['step'] || '').trim(), expected: String(m['expected'] || '').trim(), actual: String(m['actual'] || '').trim() })
        }
        for (const obj of fptColsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = toNum(m['functionaltestindex'] ?? m['testindex'])
          const colIndex = toNum(m['columnindex'] ?? m['colindex'])
          if (!t || idx === null || colIndex === null) continue
          const tdoc = ensureFpt(t, idx)
          tdoc.table.columns.push({ __index: colIndex, key: String(m['key'] || '').trim(), name: String(m['name'] || '').trim() })
        }
        for (const obj of fptCellsJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const t = tagKey(m['equipmenttag'] || m['tag'])
          const idx = toNum(m['functionaltestindex'] ?? m['testindex'])
          const rowIndex = toNum(m['rowindex'])
          const colKey = String(((m['columnkey'] ?? m['colkey']) || '')).trim()
          if (!t || idx === null || rowIndex === null || !colKey) continue
          const tdoc = ensureFpt(t, idx)
          // ensure row exists
          while ((tdoc.table.rows || []).length <= rowIndex) tdoc.table.rows.push({})
          tdoc.table.rows[rowIndex][colKey] = String(m['value'] ?? '').trim()
        }

        const buildFptsForTag = (tLower: string) => {
          const m = fptByTag.get(tLower)
          if (!m) return []
          const tests = Array.from(m.values()).sort((a: any, b: any) => (a.__index ?? 0) - (b.__index ?? 0))
          return tests.map((t: any) => {
            // finalize order
            if (Array.isArray(t.rows)) {
              t.rows = t.rows.slice().sort((a: any, b: any) => (a.__index ?? 0) - (b.__index ?? 0)).map((x: any) => {
                const out = { ...x }
                delete out.__index
                return out
              })
            }
            if (t.table && Array.isArray(t.table.columns)) {
              t.table.columns = t.table.columns.slice().sort((a: any, b: any) => (a.__index ?? 0) - (b.__index ?? 0)).map((x: any) => {
                const out = { ...x }
                delete out.__index
                return out
              })
            }
            delete t.__index
            // If table is empty, drop it (keeps payload smaller)
            const hasCols = Array.isArray(t.table?.columns) && t.table.columns.length
            const hasRows = Array.isArray(t.table?.rows) && t.table.rows.length
            if (!hasCols && !hasRows) delete t.table
            // If steps empty, drop
            if (!Array.isArray(t.rows) || t.rows.length === 0) delete t.rows
            return t
          })
        }

        // Build upload rows from Equipment sheet and attach reconstructed JSON fields.
        for (const obj of equipJson) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj || {})) m[normalizeHeader(k)] = (obj as any)[k]
          const tag = String(m['tag'] || '').trim()
          const tLower = tagKey(tag)
          const attributes = attributesByTag.has(tLower) ? JSON.stringify(attributesByTag.get(tLower)) : ''
          const components = componentMetaByTag.has(tLower) ? JSON.stringify(buildComponentsForTag(tLower)) : ''
          const checklists = checklistRowsByTag.has(tLower) ? JSON.stringify(buildChecklistsForTag(tLower)) : ''
          const functionaltests = fptByTag.has(tLower) ? JSON.stringify(buildFptsForTag(tLower)) : ''
          rows.push({
            tag,
            type: String(m['type'] || '').trim(),
            title: String(m['title'] || '').trim(),
            system: String(m['system'] || '').trim(),
            status: String(m['status'] || '').trim(),
            space: String(m['space'] || m['spacename'] || '').trim(),
            description: String(m['description'] || '').trim(),
            responsible: String(m['responsible'] || '').trim(),
            tags: String(m['tags'] || '').trim(),
            orderdate: String(m['orderdate'] || '').trim(),
            installationdate: String(m['installationdate'] || '').trim(),
            balancedate: String(m['balancedate'] || '').trim(),
            testdate: String(m['testdate'] || '').trim(),
            attributes,
            components,
            checklists,
            functionaltests,
          })
        }
      } else {
        const sheet = wb.Sheets[wb.SheetNames[0]]
        const json: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' }) as any[]
        for (const obj of json) {
          const m: Record<string, any> = {}
          for (const k of Object.keys(obj)) m[normalizeHeader(k)] = obj[k]
          rows.push({
            tag: String(m['tag'] || '').trim(),
            type: String(m['type'] || '').trim(),
            title: String(m['title'] || '').trim(),
            system: String(m['system'] || '').trim(),
            status: String(m['status'] || '').trim(),
            space: String(m['space'] || '').trim(),
            description: String(m['description'] || '').trim(),
            responsible: String(m['responsible'] || '').trim(),
            tags: String(m['tags'] || '').trim(),
            orderdate: String(m['order date'] || m['orderdate'] || '').trim(),
            installationdate: String(m['installation date'] || m['installationdate'] || '').trim(),
            balancedate: String(m['balance date'] || m['balancedate'] || '').trim(),
            testdate: String(m['test date'] || m['testdate'] || '').trim(),
            attributes: String(m['attributes'] || '').trim(),
            components: String(m['components'] || '').trim(),
            checklists: String(m['checklists'] || '').trim(),
            functionaltests: String(m['functional tests'] || m['functionaltests'] || '').trim(),
          })
        }
      }

      uploadRows.value = rows
    } catch (err: any) {
      uploadError.value = err?.message || 'Failed to parse file'
    } finally {
      uploadParsing.value = false
    }
  }
  reader.onerror = () => { uploadParsing.value = false; uploadError.value = 'Failed to read file' }
  reader.readAsArrayBuffer(file)
}

const existingProjectTagSet = computed<Set<string>>(() => {
  const pid = String(projectStore.currentProjectId || '')
  const set = new Set<string>()
  const list = Array.isArray(listEquipment.value) ? listEquipment.value : []
  for (const e of list) {
    if (String((e as any).projectId || '') !== pid) continue
    const t = String((e as any).tag || '').trim().toLowerCase()
    if (t) set.add(t)
  }
  return set
})
const existingByTagLower = computed<Map<string, any>>(() => {
  const pid = String(projectStore.currentProjectId || '')
  const map = new Map<string, any>()
  const list = Array.isArray(listEquipment.value) ? listEquipment.value : []
  for (const e of list) {
    if (String((e as any).projectId || '') !== pid) continue
    const t = String((e as any).tag || '').trim().toLowerCase()
    if (t && !map.has(t)) map.set(t, e)
  }
  return map
})

async function fetchEquipmentPage(projectId?: string) {
  const loadingRef: any = (equipmentStore as any).loading
  const setLoading = (val: boolean) => {
    if (loadingRef && typeof loadingRef === 'object' && 'value' in loadingRef) loadingRef.value = val
    else (equipmentStore as any).loading = val
  }
  setLoading(true)
  try {
    const pid = projectId ?? (projectStore.currentProjectId || '')
    if (!pid) {
      serverEquipment.value = []
      serverTotal.value = 0
      serverFetchedOnce.value = false
      return
    }
    serverFetchedOnce.value = true

    const params: any = { page: page.value, perPage: pageSize.value, includeFacets: true }
    params.projectId = pid
    if (search.value) params.search = search.value
    if (typeFilter.value) params.type = typeFilter.value
    if (systemFilter.value) params.system = systemFilter.value
    if (statusFilter.value) params.status = statusFilter.value
    if (String(locationFilter.value || '').trim()) params.location = String(locationFilter.value || '').trim()
    if (String(tagsFilter.value || '').trim()) params.tags = String(tagsFilter.value || '').trim()
      if (onlyWithChecklists.value) params.hasChecklists = '1'
      if (onlyWithFpt.value) params.hasFpt = '1'
      if (onlyWithIssues.value) params.hasIssues = '1'
      if (onlyWithChecklists.value && checklistSystemFilter.value) params.checklistSystem = checklistSystemFilter.value
      if (myChecklistsOnly.value && currentProjectRole.value) params.checklistResponsible = currentProjectRole.value
      if (sortKey.value) { params.sortBy = sortKey.value; params.sortDir = sortDir.value === 1 ? 'asc' : 'desc' }
    let data: any = {}
    if (useLocal(pid)) {
      // Offline session: read the hydrated local copy directly — no network
      // request, no failed-request noise. Filters/facets aren't available
      // offline; we show the full checked-out set.
      const local = await equipmentStore.fetchByProject(pid)
      const arr = Array.isArray(local) ? local : (equipmentStore.items || [])
      data = { items: arr, total: arr.length, totalAll: arr.length }
    } else {
      try {
        const res = await http.get('/api/equipment', { params })
        data = res && res.data ? res.data : {}
      } catch (e) {
        // navigator.onLine can lie; if the network fails while checked out,
        // fall back to the local copy anyway.
        const local = await equipmentStore.fetchByProject(pid).catch(() => null)
        const arr = Array.isArray(local) ? local : (equipmentStore.items || [])
        if (!arr.length) throw e
        data = { items: arr, total: arr.length, totalAll: arr.length }
      }
    }
    const normalizeItem = (it: any) => {
      const obj: any = { ...(it || {}) }
      obj.id = it?._id || it?.id
      // normalize space id/chain fields
      obj.spaceId = it?.spaceId || it?.space || obj.spaceId
      obj.space = obj.spaceId
      obj.spaceChain = it?.spaceChain || it?.space_path || ''
      return obj
    }
    if (Array.isArray(data.items)) serverEquipment.value = data.items.map(normalizeItem)
    else if (Array.isArray(data)) serverEquipment.value = data.map(normalizeItem)
    else serverEquipment.value = []
    serverTotal.value = Number(data.total ?? data.count ?? serverEquipment.value.length)
    serverTotalAll.value = Number(data.totalAll || serverTotal.value || serverEquipment.value.length)
    serverChecklistsTotalCount.value = Number((data as any).checklistsTotalCount || 0)
    serverChecklistSystems.value = Array.isArray((data as any).checklistSystems) ? (data as any).checklistSystems : []
    serverFptTotalCount.value = Number((data as any).fptTotalCount || 0)
    serverIssuesTotalCount.value = Number((data as any).issuesTotalCount || 0)
    if (Array.isArray(data.types)) {
      const map: Record<string, number> = {}
      const list: string[] = []
      for (const t of data.types) {
        const name = String((t as any)?.name || (t as any)?._id || t || '').trim()
        const count = Number((t as any)?.count || 0)
        if (!name) continue
        list.push(name)
        map[name] = count
      }
      serverTypes.value = list
      serverTypeCounts.value = map
    } else {
      serverTypes.value = []
      serverTypeCounts.value = {}
    }
    if (Array.isArray(data.statuses)) {
      const map: Record<string, number> = {}
      const list: string[] = []
      for (const t of data.statuses) {
        const name = String((t as any)?.name || (t as any)?._id || t || '').trim()
        const count = Number((t as any)?.count || 0)
        if (!name) continue
        list.push(name)
        map[name] = count
      }
      serverStatuses.value = list
      serverStatusCounts.value = map
    } else {
      serverStatuses.value = []
      serverStatusCounts.value = {}
    }
    if (Array.isArray(data.systems)) {
      const map: Record<string, number> = {}
      const list: string[] = []
      for (const t of data.systems) {
        const name = String((t as any)?.name || (t as any)?._id || t || '').trim()
        const count = Number((t as any)?.count || 0)
        if (!name) continue
        list.push(name)
        map[name] = count
      }
      serverSystems.value = list
      serverSystemCounts.value = map
    } else {
      serverSystems.value = []
      serverSystemCounts.value = {}
    }
    const totalPagesNow = Math.max(1, Math.ceil(Number(serverTotal.value || 0) / pageSize.value))
    if (page.value > totalPagesNow && serverTotal.value > 0) {
      page.value = totalPagesNow
      // retry with the adjusted page so UI doesn't snap to page 1 on transient empty result
      await fetchEquipmentPage(pid)
    }
  } finally {
    setLoading(false)
  }
}

// Debounce helper (small local utility)
function debounce(fn: (...args: any[]) => any, wait = 200) {
  let t: any
  return (...args: any[]) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), wait)
  }
}

const debouncedFetch = debounce(() => { fetchEquipmentPage().catch(() => {}) }, 150)
  watch([
    () => page.value,
    () => pageSize.value,
    () => sortKey.value,
    () => sortDir.value,
    () => search.value,
    () => typeFilter.value,
    () => systemFilter.value,
    () => statusFilter.value,
    () => locationFilter.value,
    () => tagsFilter.value,
    () => onlyWithChecklists.value,
    () => myChecklistsOnly.value,
    () => onlyWithFpt.value,
    () => onlyWithIssues.value,
    () => checklistSystemFilter.value,
  ], () => debouncedFetch(), { immediate: false })
const validUploadRows = computed(() => (uploadRows.value || []).filter(r => r.tag && r.type && r.title))
const uploadInvalidRowsCount = computed(() => (uploadRows.value || []).length - validUploadRows.value.length)
const uploadDuplicateTags = computed<string[]>(() => {
  const set = existingProjectTagSet.value
  return validUploadRows.value.map(r => r.tag).filter(t => set.has(String(t || '').trim().toLowerCase()))
})

type RowAction = 'create' | 'update' | 'skip'
function rowAction(r: UploadRow): RowAction {
  const exists = existingByTagLower.value.has(String(r.tag || '').trim().toLowerCase())
  if (!exists) return 'create'
  return duplicateMode.value === 'skip' ? 'skip' : 'update'
}
const plannedCreateCount = computed(() => validUploadRows.value.filter(r => rowAction(r) === 'create').length)
const plannedUpdateCount = computed(() => validUploadRows.value.filter(r => rowAction(r) === 'update').length)
const plannedSkipCount = computed(() => validUploadRows.value.filter(r => rowAction(r) === 'skip').length)

function resolveStatus(s?: string): string {
  const v = String(s || '').trim()
  if (!v) return 'Not Started'
  const m = statuses.value.find(x => x.toLowerCase() === v.toLowerCase())
  return m || 'Not Started'
}
function resolveSystem(s?: string): string {
  const v = String(s || '').trim()
  if (!v) return 'Mechanical'
  // Accept as-is; optionally, we could match against systemOptions here
  return v
}
function resolveSpaceId(name?: string): string | undefined {
  const q = String(name || '').trim().toLowerCase()
  if (!q) return undefined
  const sp = (spacesStore.items || []).find((s: any) => {
    const t = String(s?.title || '').toLowerCase()
    const g = String(s?.tag || '').toLowerCase()
    return t === q || g === q
  })
  return sp ? String(sp.id || sp._id) : undefined
}

function parseJsonMaybe<T = any>(txt?: string): T | undefined {
  const s = String(txt || '').trim()
  if (!s) return undefined
  try { return JSON.parse(s) as T } catch (e) { return undefined }
}

function normalizeEquipmentAttributes(attrs: any): Array<{ key: string; value: string }> {
  if (!attrs) return []
  if (Array.isArray(attrs)) {
    return attrs
      .map((a: any) => ({ key: String(a?.key || '').trim(), value: String(a?.value ?? '').trim() }))
      .filter((a: any) => a.key)
  }
  if (typeof attrs === 'object') {
    return Object.keys(attrs)
      .map((k) => ({ key: String(k || '').trim(), value: String((attrs as any)[k] ?? '').trim() }))
      .filter((a) => a.key)
  }
  return []
}

function parseTagsCsv(raw?: string): string[] {
  const s = String(raw || '').trim()
  if (!s) return []
  return s.split(',').map(x => String(x || '').trim()).filter(Boolean)
}

function parseDateOnlyMaybe(raw?: string): string | undefined {
  const d = isoDateOnly(raw)
  return d || undefined
}
function normalizeComponentAttributes(attrs: any): any {
  if (!attrs) return {}
  if (Array.isArray(attrs)) {
    const out: Record<string, any> = {}
    for (const it of attrs) {
      if (!it) continue
      const k = String((it.key ?? it.title ?? '').toString().trim())
      if (!k) continue
      out[k] = it.value
    }
    return out
  }
  if (typeof attrs === 'object') return attrs
  return {}
}

async function submitUploadCreate() {
  uploadError.value = ''
  const rows = validUploadRows.value
  if (!rows.length) { uploadError.value = 'No valid rows found'; return }
  const pid = String(projectStore.currentProjectId || '')
  if (!pid) { uploadError.value = 'Select a project first'; return }

  // Sequential creation to keep server stable and handle fallbacks
  creating.value = true
  try {
    let createdCount = 0
    let updatedCount = 0
    const hasVal = (s?: string) => String(s || '').trim().length > 0
    for (const r of rows) {
      const action = rowAction(r)
      if (action === 'skip') continue
      const tagLower = String(r.tag || '').trim().toLowerCase()
      const existing = existingByTagLower.value.get(tagLower)
      if (existing && action === 'update') {
        // Update path: only update fields that are provided (non-empty)
        const id = String((existing as any).id || (existing as any)._id)
        const simpleFields: any = {}
        if (hasVal(r.title)) simpleFields.title = r.title
        if (hasVal(r.type)) simpleFields.type = r.type
        if (hasVal(r.system)) simpleFields.system = r.system
        if (hasVal(r.status)) simpleFields.status = resolveStatus(r.status)
        if (hasVal(r.description)) simpleFields.description = r.description
        if (hasVal((r as any).responsible)) simpleFields.responsible = String((r as any).responsible || '').trim()
        if (hasVal((r as any).tags)) simpleFields.tags = parseTagsCsv(String((r as any).tags || ''))
        const od = parseDateOnlyMaybe((r as any).orderdate)
        const idt = parseDateOnlyMaybe((r as any).installationdate)
        const bd = parseDateOnlyMaybe((r as any).balancedate)
        const td = parseDateOnlyMaybe((r as any).testdate)
        if (od) simpleFields.orderDate = od
        if (idt) simpleFields.installationDate = idt
        if (bd) simpleFields.balanceDate = bd
        if (td) simpleFields.testDate = td
        if (hasVal(r.space)) {
          const sid = resolveSpaceId(r.space)
          if (sid) simpleFields.spaceId = sid
        }
        if (Object.keys(simpleFields).length) {
          try { await (equipmentStore as any).updateFields(id, simpleFields) } catch (e) { /* best-effort */ }
        }

        const attrsJson = hasVal((r as any).attributes) ? parseJsonMaybe<any>((r as any).attributes) : undefined
        if (attrsJson) {
          const normalized = normalizeEquipmentAttributes(attrsJson)
          try { await (equipmentStore as any).updateFields(id, { attributes: normalized }) } catch (e) { /* ignore */ }
        }
        // Nested arrays: replace only if JSON provided
        const compJson = hasVal(r.components) ? parseJsonMaybe<any[]>(r.components) : undefined
        if (Array.isArray(compJson)) {
          const mapped = compJson.map(c => ({
            tag: c?.tag || '',
            type: c?.type,
            title: c?.title,
            attributes: normalizeComponentAttributes(c?.attributes),
            status: c?.status || '',
            notes: c?.notes || '',
            issues: Array.isArray(c?.issues) ? c.issues : undefined,
          }))
          try { await (equipmentStore as any).updateFields(id, { components: mapped }) } catch (e) { /* ignore */ }
        }
        const cl = hasVal(r.checklists) ? parseJsonMaybe<any[]>(r.checklists) : undefined
        if (Array.isArray(cl)) {
          try { await (equipmentStore as any).updateFields(id, { checklists: cl }) } catch (e) { /* ignore */ }
        }
        const ft = hasVal(r.functionaltests) ? parseJsonMaybe<any[]>(r.functionaltests) : undefined
        if (Array.isArray(ft)) {
          try { await (equipmentStore as any).updateFields(id, { functionalTests: ft }) } catch (e) { /* best-effort */ }
        }
        updatedCount += 1
      } else if (!existing && action === 'create') {
        // Create path
        const payload: any = {
          projectId: pid,
          tag: r.tag,
          type: r.type,
          title: r.title,
          system: resolveSystem(r.system),
          status: resolveStatus(r.status),
          description: r.description || undefined,
        }
        if (hasVal((r as any).responsible)) payload.responsible = String((r as any).responsible || '').trim()
        if (hasVal((r as any).tags)) payload.tags = parseTagsCsv(String((r as any).tags || ''))
        const od = parseDateOnlyMaybe((r as any).orderdate)
        const idt = parseDateOnlyMaybe((r as any).installationdate)
        const bd = parseDateOnlyMaybe((r as any).balancedate)
        const td = parseDateOnlyMaybe((r as any).testdate)
        if (od) payload.orderDate = od
        if (idt) payload.installationDate = idt
        if (bd) payload.balanceDate = bd
        if (td) payload.testDate = td
        const sid = resolveSpaceId(r.space)
        if (sid) payload.spaceId = sid

        const attrsJson = parseJsonMaybe<any>((r as any).attributes)
        if (attrsJson) payload.attributes = normalizeEquipmentAttributes(attrsJson)

        const compJson = parseJsonMaybe<any[]>(r.components)
        if (Array.isArray(compJson)) {
          payload.components = compJson.map(c => ({
            tag: c?.tag || '',
            type: c?.type,
            title: c?.title,
            attributes: normalizeComponentAttributes(c?.attributes),
            status: c?.status || '',
            notes: c?.notes || '',
            issues: Array.isArray(c?.issues) ? c.issues : undefined,
          }))
        }
        const cl = parseJsonMaybe<any[]>(r.checklists)
        if (Array.isArray(cl)) payload.checklists = cl
        const ft = parseJsonMaybe<any[]>(r.functionaltests)
        if (Array.isArray(ft)) payload.functionalTests = ft

        try {
          await equipmentStore.create(payload as Equipment)
        } catch (err: any) {
          // Fallback: minimal and patch heavy fields
          const minimal: any = {
            projectId: pid,
            tag: payload.tag,
            title: payload.title,
            type: payload.type,
            status: payload.status,
          }
          if (payload.system) minimal.system = payload.system
          if (payload.description) minimal.description = payload.description
          if (payload.spaceId) minimal.spaceId = payload.spaceId
          const created = await equipmentStore.create(minimal)
          const createdId = String((created as any).id || (created as any)._id)
          try { if (payload.components) await equipmentStore.updateFields(createdId, { components: payload.components } as any) } catch (e) { /* best-effort */ }
          try { if (payload.attributes) await equipmentStore.updateFields(createdId, { attributes: payload.attributes } as any) } catch (e) { /* best-effort */ }
          try { if (payload.checklists) await equipmentStore.updateFields(createdId, { checklists: payload.checklists } as any) } catch (e) { /* best-effort */ }
          try { if (payload.functionalTests) await equipmentStore.updateFields(createdId, { functionalTests: payload.functionalTests } as any) } catch (e) { /* best-effort */ }
        }
        createdCount += 1
      }
    }
    await equipmentStore.fetchByProject(pid)
    ui.showSuccess(`Imported: ${updatedCount} updated, ${createdCount} created`)
    // reset modal state
    showUploadDialog.value = false
    uploadRows.value = []
    uploadFileName.value = ''
  } catch (e: any) {
    uploadError.value = e?.response?.data?.error || e?.message || 'Failed to create equipment from upload'
  } finally {
    creating.value = false
  }
}

function downloadUploadTemplate() {
  const wb = XLSX.utils.book_new()

  const equipmentRows = [
    {
      tag: 'EQ-001',
      type: 'Pump',
      title: 'Chilled Water Pump 1',
      system: 'Mechanical',
      status: 'Not Started',
      space: 'Level 1 - Mechanical Room',
      description: 'Example equipment created via upload',
      responsible: '',
      tags: 'example, import',
      orderDate: '',
      installationDate: '',
      balanceDate: '',
      testDate: '',
    },
  ]

  const attributesRows = [
    { equipmentTag: 'EQ-001', key: 'Voltage', value: '480V' },
    { equipmentTag: 'EQ-001', key: 'Phase', value: '3' },
  ]

  const componentsRows = [
    {
      equipmentTag: 'EQ-001',
      componentIndex: 0,
      componentTag: 'CMP-001',
      type: 'Motor',
      title: 'Motor 5hp',
      status: 'Not Started',
      notes: '',
      Attributes: 'Horsepower: 5hp\nVoltage: 480V',
    },
  ]

  const checklistsRows = [
    {
      equipmentTag: 'EQ-001',
      checklistIndex: 0,
      checklistNumber: 1,
      checklistTitle: 'Pre-Start',
      checklistType: '',
      checklistSystem: 'Mechanical',
      checklistResponsible: '',
      Questions: '# | Number [number] | Question [question_text] | Answer [answer] | Notes [notes] | CX Answer [cx_answer] | OPR Item Ids [oprItemIds]\n1 | 1 | Verify power |  |  |  | ',
    },
  ]

  const functionalTestsRows = [
    {
      equipmentTag: 'EQ-001',
      functionalTestIndex: 0,
      functionalTestNumber: 1,
      kind: 'sequence',
      name: 'Spin Test',
      pass: '',
      notes: '',
      description: '',
      oprItemIds: '',
      stepIndex: 0,
      step: 'Start motor',
      expected: 'Motor spins',
      actual: '',
      rowPass: '',
      rowNotes: '',
      results: '',
    },
  ]

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(equipmentRows), 'Equipment')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(attributesRows), 'Attributes')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(componentsRows), 'Components')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(checklistsRows), 'Checklists')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(functionalTestsRows), 'FunctionalTests')

  const array = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const blob = new Blob([array], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'equipment-upload-template.xlsx'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// --- List report (Phase 4): shared ListReportMenu inputs -------------------
const projectNameForReport = computed(() => String((projectStore.currentProject as any)?.name || ''))
const equipmentReportTitle = computed(() => projectNameForReport.value ? `${projectNameForReport.value} - Equipment List` : 'Equipment List')
const equipmentReportCtx = () => ({ spacesById: (spacesStore as any).byId || {} })

// All equipment matching the current filters. The list is server-paginated,
// so reports page through the API (mirroring fetchEquipmentPage's params)
// instead of exporting just the visible page. Hard cap: 5000 rows.
async function fetchAllFilteredEquipment(): Promise<any[]> {
  const pid = String(projectStore.currentProjectId || '')
  if (!pid) return []
  if (useLocal(pid)) {
    const local = await equipmentStore.fetchByProject(pid)
    return Array.isArray(local) ? local : (equipmentStore.items || [])
  }
  const baseParams: any = { projectId: pid, includeDetails: 1 }
  if (search.value) baseParams.search = search.value
  if (typeFilter.value) baseParams.type = typeFilter.value
  if (systemFilter.value) baseParams.system = systemFilter.value
  if (statusFilter.value) baseParams.status = statusFilter.value
  if (String(locationFilter.value || '').trim()) baseParams.location = String(locationFilter.value || '').trim()
  if (String(tagsFilter.value || '').trim()) baseParams.tags = String(tagsFilter.value || '').trim()
  if (onlyWithChecklists.value) baseParams.hasChecklists = '1'
  if (onlyWithFpt.value) baseParams.hasFpt = '1'
  if (onlyWithIssues.value) baseParams.hasIssues = '1'
  if (onlyWithChecklists.value && checklistSystemFilter.value) baseParams.checklistSystem = checklistSystemFilter.value
  if (myChecklistsOnly.value && currentProjectRole.value) baseParams.checklistResponsible = currentProjectRole.value
  if (sortKey.value) { baseParams.sortBy = sortKey.value; baseParams.sortDir = sortDir.value === 1 ? 'asc' : 'desc' }

  const out: any[] = []
  const perPage = 200
  for (let p = 1; p <= 25; p++) {
    const { data } = await http.get('/api/equipment', { params: { ...baseParams, page: p, perPage } })
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : [])
    out.push(...items)
    const total = Number(data?.total || 0)
    if (!items.length || (total && out.length >= total) || items.length < perPage) break
  }
  return out
}

async function downloadEquipmentList() {
  const pid = projectStore.currentProjectId || localStorage.getItem('selectedProjectId') || ''
  if (!pid) {
    ui.showError('Select a project first')
    return
  }
  const params: any = {
    projectId: pid,
    search: search.value || '',
    type: typeFilter.value || '',
    status: statusFilter.value || '',
    system: systemFilter.value || '',
  }
  if (String(locationFilter.value || '').trim()) params.location = String(locationFilter.value || '').trim()
  if (String(tagsFilter.value || '').trim()) params.tags = String(tagsFilter.value || '').trim()
    if (onlyWithChecklists.value) params.hasChecklists = '1'
    if (onlyWithFpt.value) params.hasFpt = '1'
    if (onlyWithIssues.value) params.hasIssues = '1'
    if (onlyWithChecklists.value && checklistSystemFilter.value) params.checklistSystem = checklistSystemFilter.value
    if (myChecklistsOnly.value && currentProjectRole.value) params.checklistResponsible = currentProjectRole.value
    try {
      const res = await http.get('/api/equipment/export', {
        params,
      responseType: 'blob'
    })
      const blob = res.data instanceof Blob
        ? res.data
        : new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = URL.createObjectURL(blob)
    const proj: any = projectStore.currentProject as any
    const name = String(proj?.title || proj?.name || 'project')
    const safeName = name.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_-]+/g, '')
    const today = new Date().toISOString().slice(0, 10)
    const a = document.createElement('a')
    a.href = url
      a.download = `${safeName}-equipment-${today}.xlsx`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to download equipment')
  }
}
</script>
