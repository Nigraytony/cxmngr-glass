import { api } from './api'
import { useUiStore } from '../stores/ui'
import { useAuthStore } from '../stores/auth'
import { isOfflineSessionActive, getCheckedOutProjectId, setOnline, isNetworkFailure, isReplaying } from '../data/offlineGate'

export const http = api

// Single-flight refresh to avoid multiple concurrent refresh calls.
let refreshInFlight: Promise<boolean> | null = null
async function refreshOnce(auth: any): Promise<boolean> {
  if (!auth || typeof auth.refresh !== 'function') return false
  if (!refreshInFlight) {
    refreshInFlight = Promise.resolve()
      .then(() => auth.refresh())
      .then((ok: any) => Boolean(ok))
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null
      })
  }
  return refreshInFlight
}

let lastPlanLimitToastAt = 0
function maybeShowPlanLimitToast(payload?: any) {
  const now = Date.now()
  if (now - lastPlanLimitToastAt < 10_000) return
  lastPlanLimitToastAt = now

  const code = payload?.code || payload?.errorCode
  const resource = payload?.resource ? String(payload.resource) : ''
  const msg =
    code === 'PLAN_LIMIT_REACHED'
      ? `Plan limit reached${resource ? ` for ${resource}` : ''}. Upgrade your project subscription to continue.`
      : 'Subscription required or payment needed. Update your project subscription to continue.'

  try {
    const ui = useUiStore()
    ui.showWarning(msg, { duration: 10_000 })
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(msg)
  }
}

let lastSessionExpiredToastAt = 0
function markSessionExpired(reason: 'expired' | 'inactive' = 'expired') {
  const now = Date.now()
  if (now - lastSessionExpiredToastAt < 10_000) return
  lastSessionExpiredToastAt = now
  try {
    sessionStorage.setItem('auth.sessionExpired', '1')
    sessionStorage.setItem('auth.sessionExpiredReason', reason)
  } catch (e) { /* ignore */ }
}

function isAuthEndpoint(url: string) {
  const u = String(url || '')
  return (
    u.includes('/api/users/login') ||
    u.includes('/api/users/register') ||
    u.includes('/api/users/refresh') ||
    u.includes('/api/users/logout') ||
    u.includes('/api/users/forgot') ||
    u.includes('/api/users/reset')
  )
}

http.interceptors.response.use(
  (res) => {
    // A successful response proves real connectivity. While checked out, keep
    // the offline gate in sync so reads/writes resume hitting the network once
    // we're back (the browser's online/offline events can't be trusted alone).
    try { if (getCheckedOutProjectId()) setOnline(true) } catch (e) { /* ignore */ }
    return res
  },
  async (err) => {
    // A genuine connectivity failure while checked out flips the gate to
    // offline so subsequent repository calls serve local data + queue writes —
    // even when navigator.onLine wrongly reports we're up. Not during check-in
    // replay (a network drop there must abort the sync, not look "offline").
    try {
      if (getCheckedOutProjectId() && !isReplaying() && isNetworkFailure(err)) setOnline(false)
    } catch (e) { /* ignore */ }
    try {
      const status = err?.response?.status
      const payload = err?.response?.data
      const url = String(err?.config?.url || '')
      const originalRequest = err?.config || {}

      // If the API says we're not authorized and we currently have a token,
      // attempt a refresh and retry once before treating it as session expiry.
      if (status === 401 && !isAuthEndpoint(url)) {
        const auth = (() => {
          try { return useAuthStore() } catch (e) { return null }
        })()

        const alreadyRetried = Boolean((originalRequest as any)._retry)
        const hasToken = Boolean(auth && (auth.accessToken || auth.isAuthenticated))

        if (auth && hasToken && !alreadyRetried) {
          (originalRequest as any)._retry = true

          const ok = await refreshOnce(auth)
          if (ok) {
            try {
              // Ensure the retried request uses the latest token.
              const token = auth.accessToken
              if (token) {
                originalRequest.headers = { ...(originalRequest.headers || {}), Authorization: `Bearer ${token}` }
              }
            } catch (e) {
              // ignore
            }
            return http.request(originalRequest)
          }
        }

        // Refresh failed. If the user has been idle past the inactivity window,
        // treat this as a true timeout and force them back to /login. If they
        // are still actively working, surface a modal asking them to re-sign
        // in — don't blow away the page they're on (and any unsaved work).
        if (auth && hasToken) {
          const inactive = typeof auth.isInactiveExceeded === 'function'
            ? Boolean(auth.isInactiveExceeded())
            : true

          // While checked out + offline, never hard-redirect to /login: that
          // would discard queued offline edits. Surface the re-auth modal
          // (which preserves the page) instead. See offline Phase 1 (D1).
          if (inactive && !isOfflineSessionActive()) {
            markSessionExpired('inactive')
            try {
              if (typeof auth.expireSession === 'function') await auth.expireSession('inactive')
              else auth.clearSession()
            } catch (e) { /* ignore */ }
            try {
              if (typeof window !== 'undefined' && window.location && window.location.pathname !== '/login') {
                window.location.assign('/login')
              }
            } catch (e) {
              // ignore
            }
          } else if (typeof (auth as any).requireReAuth === 'function') {
            try { (auth as any).requireReAuth() } catch (e) { /* ignore */ }
          }
        }
      }

      // A project without the OPR add-on isn't a payment problem, and the app asks
      // about OPR in the background; the OPR screens explain the add-on themselves.
      if ((status === 402 && payload?.code !== 'OPR_ADDON_REQUIRED') || payload?.code === 'PLAN_LIMIT_REACHED') {
        maybeShowPlanLimitToast(payload)
      }
    } catch (e) {
      // ignore
    }
    return Promise.reject(err)
  }
)

export default http
