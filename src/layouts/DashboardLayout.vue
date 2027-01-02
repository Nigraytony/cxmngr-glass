<template>
  <div class="app-bg h-screen text-white overflow-hidden">
    <div class="flex h-full w-full">
      <Sidebar
        :open="ui.sidebarOpen"
        @toggle="ui.toggleSidebar()"
      />

      <div
        class="flex-1 flex flex-col min-w-0 h-full transition-all duration-300"
      >
        <Topbar
          class="sticky top-0 z-30"
          :name="auth.name"
          @toggle-sidebar="ui.toggleSidebar()"
          @logout="handleLogout"
        />
        <main
          class="flex-1 p-6 min-w-0"
          :class="isAgentRoute ? 'overflow-hidden flex flex-col min-h-0' : 'overflow-y-auto'"
        >
          <div
            v-if="offlineBanner"
            class="mb-4 rounded-lg border border-amber-400/40 bg-amber-500/20 px-4 py-2 text-sm text-amber-100"
            role="status"
          >
            {{ offlineBanner }}
          </div>
          <div
            v-if="pageUnavailable"
            class="mx-auto mt-16 max-w-md rounded-2xl border border-white/10 bg-white/5 p-8 text-center"
          >
            <h1 class="text-lg font-semibold">
              Not available offline
            </h1>
            <p class="mt-2 text-sm text-white/70">
              This page needs a connection. Equipment, systems, spaces, activities, issues, tasks and templates are saved on this device.
            </p>
          </div>
          <template v-else-if="isAgentRoute">
            <div class="flex-1 min-h-0">
              <Suspense>
                <template #default>
                  <RouterView />
                </template>
                <template #fallback>
                  <Spinner />
                </template>
              </Suspense>
            </div>
            <AppFooter class="mt-8" />
          </template>
          <template v-else>
            <div class="min-h-full flex flex-col">
              <div class="flex-1 min-h-0">
                <Suspense>
                  <template #default>
                    <RouterView />
                  </template>
                  <template #fallback>
                    <Spinner />
                  </template>
                </Suspense>
              </div>
              <AppFooter class="mt-8" />
            </div>
          </template>
        </main>
      </div>
    </div>

  </div>
</template>

<script setup>
import Sidebar from '../components/Sidebar.vue'
import Topbar from '../components/Topbar.vue'
import Spinner from '../components/Spinner.vue'
import AppFooter from '../components/AppFooter.vue'
import { useUiStore } from '../stores/ui'
import { useAuthStore } from '../stores/auth'
import { computed, ref, watch, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '../stores/project'
import { useOprStore } from '../stores/opr'
import { useOfflineStore } from '../stores/offline'
import { isOnlineOnlyPage, isReadOnlyOffline } from '../utils/offlinePages'

const ui = useUiStore()
const auth = useAuthStore()
const projectStore = useProjectStore()
const opr = useOprStore()
const router = useRouter()
const route = useRoute()
const isAgentRoute = computed(() => route.name === 'agent')

// Without a connection, say what is missing instead of showing an empty page.
// A page that was already open stays, so nothing typed on it is lost.
const offline = useOfflineStore()
const workingOffline = computed(() => offline.isCheckedOut && !offline.isOnline)
const openedOnline = ref(true)
watch([() => route.name, () => offline.isOnline], ([name, online], [prevName]) => {
  if (online) openedOnline.value = true
  else if (name !== prevName) openedOnline.value = false
}, { immediate: true })
const pageUnavailable = computed(() => workingOffline.value && isOnlineOnlyPage(route.name) && !openedOnline.value)
const offlineBanner = computed(() => {
  if (!workingOffline.value || pageUnavailable.value) return ''
  if (isOnlineOnlyPage(route.name)) return 'You are offline. This page needs a connection to load or save anything.'
  if (isReadOnlyOffline(route.name)) return 'You are offline. You can add photos to templates and create equipment from them; other changes need a connection.'
  return ''
})

// Default sidebar state in ui.js is `true`, which lands mobile users on a
// full-screen sidebar covering the page they came to see. On <md viewports
// close it at mount so the content is visible; the user can re-open via the
// Topbar hamburger.
onMounted(() => {
  try {
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches) {
      ui.closeSidebar()
    }
  } catch (_) { /* ignore */ }
})

const resolvedProjectId = computed(() => String(projectStore.currentProjectId || localStorage.getItem('selectedProjectId') || '').trim())

let workshopCheckTimer = null
let workshopCheckInFlight = false
async function checkForActiveOprWorkshop(projectId) {
  const pid = String(projectId || '').trim()
  if (!pid) return
  if (!auth.isAuthenticated) return
  if (workshopCheckInFlight) return
  workshopCheckInFlight = true
  try {
    await opr.fetchWorkshop(pid)
  } catch (e) {
    // Add-on not enabled or access denied; treat as no active workshop.
    try { opr.workshop = null } catch (_) { /* ignore */ }
  } finally {
    workshopCheckInFlight = false
  }

  const ws = opr.workshop
  const active = Boolean(ws && ws.startedAt && !ws.endedAt)
  if (!active) return
  if (String(route.path || '').startsWith('/app/opr')) return

  const dismissKey = `oprWorkshopPromptDismissed:${pid}:${String(ws.id || '')}:${String(ws.startedAt || '')}`
  try {
    if (sessionStorage.getItem(dismissKey) === '1') return
  } catch (e) { /* ignore */ }

  // Avoid re-showing the same toast if it's already visible
  try {
    if (ui.toast && ui.toast.show && ui.toast.dismissKey === dismissKey) return
  } catch (e) { /* ignore */ }

  const name = String(ws.name || '').trim()
  ui.showToast({
    message: `An OPR Workshop session is live${name ? `: ${name}` : ''}.`,
    variant: 'info',
    duration: 12000,
    actionLabel: 'Enter Workshop',
    actionTo: '/app/opr',
    dismissKey,
  })
}

watch(
  [() => auth.authReady, () => resolvedProjectId.value],
  ([ready, pid], [_prevReady, prevPid]) => {
    if (!ready) return
    if (pid && pid !== prevPid) {
      try { opr.workshop = null } catch (_) { /* ignore */ }
      try { opr.attendee = null } catch (_) { /* ignore */ }
    }
    if (workshopCheckTimer) clearTimeout(workshopCheckTimer)
    // slight delay to avoid racing initial project fetches during navigation
    workshopCheckTimer = setTimeout(() => checkForActiveOprWorkshop(pid), 250)
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  if (workshopCheckTimer) clearTimeout(workshopCheckTimer)
})

async function handleLogout() {
  try {
    await auth.logout()
  } finally {
    try {
      await router.replace({ name: 'login' })
    } catch (e) {
      try {
        if (typeof window !== 'undefined' && window.location) window.location.assign('/login')
      } catch (_) { /* ignore */ }
    }
  }
}
</script>
