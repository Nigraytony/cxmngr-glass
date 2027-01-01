// Offline state store (Phase 1 — see docs/offline_phase1_design.md).
//
// Exposes connectivity, checkout status, and the pending-edit count, plus thin
// wrappers over the checkout engine. This store is INERT until init() is
// called — nothing in app boot wires it yet, so importing it has no effect on
// the online app.
import { liveQuery, type Subscription } from 'dexie'
import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { outbox } from '../data/outbox'
import http from '../utils/http'
import { setCheckedOutProject, setOnline, isOnline as gateIsOnline, onOnlineChange, simulateOffline, isSimulatedOffline } from '../data/offlineGate'
import { isOfflineEnabled, setOfflineEnabled } from '../data/offlineFeature'
import { registerOfflineServiceWorker, unregisterOfflineServiceWorker } from '../data/offlineServiceWorker'
import { getDeviceId } from '../data/deviceId'
import { acquireCheckout, releaseCheckout, redeemGrant } from '../data/checkoutClient'
import { useAuthStore } from './auth'
import { useProjectStore } from './project'
import { useUiStore } from './ui'
import {
  checkoutProject,
  completeCheckout,
  checkInProject,
  discardCheckout,
  getCheckoutMeta,
  dropOp,
  restoreDeleted,
  confirmDelete,
  type CheckInReport,
  type CheckoutSummary,
} from '../data/checkout'
import { db, type EntityType, type OutboxOp } from '../data/db'
import { failedPhotos, pendingPhotoCount, removePendingPhoto, type OfflinePhotoRow } from '../data/offlinePhotos'
import type { Choice } from '../data/merge'
import { saveOfflineSession } from '../data/offlineSession'

/** A queued change that check-in could not finish on its own. */
export interface StuckChange {
  op: OutboxOp
  name: string
}

const TABLES = {
  activity: 'activities', issue: 'issues', equipment: 'equipment', action: 'actions', space: 'spaces', system: 'systems', task: 'tasks',
} as const

async function recordName(entity: EntityType, id: string, op?: OutboxOp): Promise<string> {
  const local = await db[TABLES[entity]].get(id)
  const r = { ...(op?.base || {}), ...(local || {}), ...(op?.payload || {}) }
  return [r.tag, r.title || r.name].filter(Boolean).join(' – ') || 'Untitled'
}

export const useOfflineStore = defineStore('offline', () => {
  // Per-device beta opt-in (the `offline.enabled` flag), reactive so the
  // settings toggle shows/hides the sidebar control without a reload.
  const featureEnabled = ref(isOfflineEnabled())
  function setFeatureEnabled(on: boolean) {
    setOfflineEnabled(on)
    featureEnabled.value = on
    // Install/tear down the asset-precaching service worker alongside the flag,
    // so the SW only ever runs for opt-in beta devices.
    if (on) registerOfflineServiceWorker().catch(() => {})
    else unregisterOfflineServiceWorker().catch(() => {})
  }

  const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
  const checkedOutProjectId = ref<string | null>(null)
  const checkedOutAt = ref<number | null>(null)
  const saved = ref<Record<string, number>>({}) // what the checkout saved, by kind
  const pendingCount = ref(0)
  const syncing = ref(false)
  // Left over from the last check-in, for the review screen.
  const stuck = ref<StuckChange[]>([])
  const stuckPhotos = ref<OfflinePhotoRow[]>([])
  const reviewCount = computed(() => stuck.value.length + stuckPhotos.value.length)

  const isCheckedOut = computed(() => !!checkedOutProjectId.value)

  // Offline you can only work on the project you checked out. If the selected
  // project has drifted to a different one (e.g. a stale localStorage selection
  // on relaunch), switch back — otherwise the list pages query IndexedDB for the
  // wrong project and show empty. Only intervene offline; online, browsing other
  // projects is fine.
  let lastPinnedNoticeFor = ''
  watch([isCheckedOut, isOnline, checkedOutProjectId], () => {
    if (!isCheckedOut.value || isOnline.value) return
    const pid = checkedOutProjectId.value
    if (!pid) return
    try {
      const projectStore = useProjectStore()
      if (String(projectStore.currentProjectId || '') !== String(pid)) {
        projectStore.setCurrentProject(pid)
        if (lastPinnedNoticeFor !== pid) {
          lastPinnedNoticeFor = pid
          try { useUiStore().showWarning('Offline — switched to your checked-out project.', { duration: 5000 }) } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }, { immediate: true })

  function handleOnline() { setOnline(true) }
  function handleOffline() { setOnline(false) }
  onOnlineChange((value) => {
    isOnline.value = value
    if (value && isCheckedOut.value) {
      ensureOnlineSession().catch(() => { /* sign-in is asked for when needed */ }).then(finishOldCheckout)
    }
  })

  // The browser only reports whether there is a network, not whether the server
  // answers, so after a failed request look for the server until it does. Any
  // answer switches us back online (utils/http.ts).
  async function lookForServer() {
    if (isOnline.value || isSimulatedOffline() || !isCheckedOut.value || navigator.onLine === false) return
    try { await http.get('/api/health', { timeout: 10_000 }) } catch (_) { /* still away */ }
  }

  // Manually force connectivity state (beta UI affordance for testing offline
  // mode without dropping the real network).
  function setSimulatedOffline(off: boolean) {
    simulateOffline(off)
  }

  let listening = false
  let serverTimer: ReturnType<typeof setInterval> | undefined
  function startListening() {
    if (listening || typeof window === 'undefined') return
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    serverTimer = setInterval(lookForServer, 20_000)
    listening = true
  }
  function stopListening() {
    if (!listening || typeof window === 'undefined') return
    window.removeEventListener('online', handleOnline)
    window.removeEventListener('offline', handleOffline)
    clearInterval(serverTimer)
    listening = false
  }

  // A checkout made by an older app version lacks the kinds of records added since.
  async function finishOldCheckout() {
    try {
      if (isOnline.value && await completeCheckout()) await refresh()
    } catch (_) { /* tried again next time we're online */ }
  }

  // Re-read checkout meta + pending count from IndexedDB, keeping the routing
  // gate in sync so repositories pick the right backend.
  async function refresh() {
    const meta = await getCheckoutMeta()
    checkedOutProjectId.value = meta?.projectId ?? null
    checkedOutAt.value = meta?.checkedOutAt ?? null
    saved.value = meta?.saved ?? {}
    setCheckedOutProject(checkedOutProjectId.value)
    await refreshPending()
  }

  async function refreshPending() {
    const ops = await outbox.all()
    pendingCount.value = ops.length + (await pendingPhotoCount())
    stuck.value = await Promise.all(
      ops.filter((op) => op.review || op.error).map(async (op) => ({ op, name: await recordName(op.entity, op.entityId, op) })),
    )
    stuckPhotos.value = await failedPhotos()
  }

  let watching: Subscription | undefined
  async function init() {
    // The gate may already know better than the browser (app opened offline).
    isOnline.value = gateIsOnline()
    startListening()
    // Precache the app shell so route chunks load offline. init() only runs
    // when the offline beta is enabled, so this stays scoped to opt-in devices.
    registerOfflineServiceWorker().catch(() => {})
    await refresh()
    // Keep the pending count right as edits and photos are queued.
    watching ||= liveQuery(async () => [await db.outbox.toArray(), await db.photos.toCollection().primaryKeys()])
      .subscribe({ next: () => { refreshPending().catch(() => { /* next change retries */ }) } })
    // Checkouts made before the app could be reopened offline, and profile edits.
    if (isOnline.value) await rememberSession()
    await finishOldCheckout()
  }

  // Leave what is needed to reopen this project without a network.
  async function rememberSession(): Promise<void> {
    const auth = useAuthStore()
    if (!checkedOutProjectId.value || !auth.accessToken) return
    await saveOfflineSession(auth.user, useProjectStore().currentProject)
  }

  // Acquire the server-side lock + offline grant, then hydrate local data.
  // Requires the network and a valid session (it's the online entry point).
  async function checkout(projectId: string): Promise<CheckoutSummary> {
    const deviceId = getDeviceId()
    const grant = await acquireCheckout(projectId, deviceId)
    const summary = await checkoutProject(projectId, {
      grant: { deviceId, grant: grant.grant, grantExpiresAt: new Date(grant.expiresAt).getTime() },
    })
    await refresh()
    await rememberSession()
    return summary
  }

  // If our access token lapsed during the offline session, redeem the stored
  // grant for a fresh one before any networked check-in work.
  async function ensureOnlineSession(): Promise<void> {
    const auth = useAuthStore()
    const tokenLive = auth.isAuthenticated && !auth.willAccessTokenExpireSoon(0)
    if (tokenLive) return
    const meta = await getCheckoutMeta()
    if (!meta?.grant) return
    try {
      const data = await redeemGrant(meta.grant)
      auth.applyRedeemedSession(data)
    } catch (_) {
      // Fall through — the normal refresh-cookie path may still authenticate.
    }
  }

  // Drain the outbox to the server. On a clean drain (nothing left), release the
  // server lock and clear the local copy, ending the offline session.
  async function checkIn(): Promise<CheckInReport> {
    syncing.value = true
    try {
      await ensureOnlineSession()
      const report = await checkInProject()
      if (report.remaining === 0 && !report.aborted) {
        const pid = checkedOutProjectId.value
        if (pid) {
          try { await releaseCheckout(pid) } catch (_) { /* lock will expire if release fails */ }
        }
        await discardCheckout()
      }
      await refresh()
      return report
    } finally {
      syncing.value = false
    }
  }

  // Answers from the review screen. Each is saved right away and takes effect
  // at the next check-in, so closing the app halfway loses nothing.
  async function chooseFields(op: OutboxOp, choices: Record<string, Choice>) {
    await outbox.save({ ...op, choices: { ...(op.choices || {}), ...choices } })
  }
  async function dropChange(op: OutboxOp) { await dropOp(op) }
  async function restoreRecord(op: OutboxOp) { await restoreDeleted(op) }
  async function deleteAnyway(op: OutboxOp) { await confirmDelete(op) }
  async function dropPhoto(localId: string) { await removePendingPhoto(localId) }

  // Abandon offline changes: release the server lock (best-effort) and wipe the
  // local copy + queue.
  async function discard(): Promise<void> {
    const pid = checkedOutProjectId.value
    if (pid) {
      try { await releaseCheckout(pid) } catch (_) { /* best-effort */ }
    }
    await discardCheckout()
    await refresh()
  }

  return {
    featureEnabled,
    setFeatureEnabled,
    isOnline,
    checkedOutProjectId,
    checkedOutAt,
    saved,
    pendingCount,
    syncing,
    stuck,
    stuckPhotos,
    reviewCount,
    isCheckedOut,
    init,
    refresh,
    startListening,
    stopListening,
    setSimulatedOffline,
    checkout,
    checkIn,
    chooseFields,
    dropChange,
    restoreRecord,
    deleteAnyway,
    dropPhoto,
    discard,
  }
})
