import { createRouter, createWebHistory, START_LOCATION } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useProjectStore } from '../stores/project'
import { useUiStore } from '../stores/ui'
import { INVITATIONS_ROUTE, rememberInviteToken } from '../utils/inviteLink'
import { isFreshVisit, startLocation } from '../utils/startPage'
import { planIncludes, planKeyOf } from '../utils/planAccess'

const Login = () => import('../pages/auth/Login.vue')
const Register = () => import('../pages/auth/Register.vue')
const ForgotPassword = () => import('../pages/auth/ForgotPassword.vue')
const ResetPassword = () => import('../pages/auth/ResetPassword.vue')
const DashboardLayout = () => import('../layouts/DashboardLayout.vue')
const DashboardHome = () => import('../pages/dashboard/DashboardHome.vue')
const IssueEdit = () => import('../pages/issues/IssueEdit.vue')
const Profile = () => import('../pages/profile/Profile.vue')
const ProjectEdit = () => import('../pages/projects/ProjectEdit.vue')
const WebhookEvents = () => import('../pages/admin/WebhookEvents.vue')
const AdminRoles = () => import('../pages/admin/Roles.vue')
const AdminDashboard = () => import('../pages/admin/AdminDashboard.vue')
const AdminUsers = () => import('../pages/admin/Users.vue')
const AdminProjects = () => import('../pages/admin/Projects.vue')
const AdminTemplates = () => import('../pages/admin/Templates.vue')
const AdminTaskTemplates = () => import('../pages/admin/TaskTemplates.vue')
const AdminTaskTemplateEdit = () => import('../pages/admin/TaskTemplateEdit.vue')
const AdminAssistantArticles = () => import('../pages/admin/AssistantArticles.vue')
const AdminBilling = () => import('../pages/admin/Billing.vue')
const ActivityEdit = () => import('../pages/activities/ActivityEdit.vue')
const SpaceEdit = () => import('../pages/spaces/EditSpaces.vue')
const EquipmentEdit = () => import('../pages/equipment/EquipmentEdit.vue')
const SystemEdit = () => import('../pages/systems/SystemEdit.vue')
// Use the cleaned up editor component to avoid malformed legacy file
const TemplateEdit = () => import('../pages/templates/TemplateEditor.vue')
const Agent = () => import('../pages/agent/Agent.vue')
const OprWorkshop = () => import('../pages/opr/OprWorkshop.vue')
const OprItems = () => import('../pages/opr/OprItems.vue')
// Marketing/public homepage
const HomePage = () => import('../pages/home/HomePage.vue')
const Pricing = () => import('../pages/Pricing.vue')
const Download = () => import('../pages/Download.vue')
const Privacy = () => import('../pages/Privacy.vue')
const Demo = () => import('../pages/Demo.vue')
const BillingReturn = () => import('../pages/account/BillingReturn.vue')

const routes = [
  { path: '/login', name: 'login', component: Login, meta: { guestOnly: true } },
  { path: '/register', name: 'register', component: Register, meta: { guestOnly: true } },
  { path: '/forgot-password', name: 'forgot-password', component: ForgotPassword, meta: { guestOnly: true } },
  { path: '/reset-password', name: 'reset-password', component: ResetPassword, meta: { guestOnly: true } },
  // Public marketing homepage
  { path: '/', name: 'home', component: HomePage, meta: { guestOnly: true } },
  { path: '/pricing', name: 'pricing', component: Pricing, meta: { guestOnly: true } },
  // Desktop installers: open to everyone, signed in or not.
  { path: '/download', name: 'download', component: Download },
  { path: '/privacy', name: 'privacy', component: Privacy },
  // Self-serve live demo: auto signs into the shared demo account and enters the app.
  { path: '/demo', name: 'demo', component: Demo },
  {
    path: '/app',
    component: DashboardLayout,
    meta: { requiresAuth: true },
    children: [
      { path: '', name: 'dashboard', component: DashboardHome },
      { path: 'agent', name: 'agent', component: Agent },
      { path: 'opr', name: 'opr', component: OprWorkshop },
      { path: 'opr/items', name: 'opr-items', component: OprItems },
      { path: 'issues', name: 'issues', component: () => import(/* webpackChunkName: "issues" */ '../pages/issues/IssuesList.vue') },
    { path: 'issues/:id', name: 'issue-edit', component: IssueEdit, props: true },
  { path: 'activities', name: 'activities', component: () => import(/* webpackChunkName: "activities" */ '../pages/activities/ActivitiesList.vue') },
  { path: 'activities/:id', name: 'activity-edit', component: ActivityEdit, props: true },
      { path: 'spaces', name: 'spaces', component: () => import(/* webpackChunkName: "spaces" */ '../pages/spaces/SpacesList.vue') },
      { path: 'equipment', name: 'equipment', component: () => import(/* webpackChunkName: "equipment" */ '../pages/equipment/EquipmentList.vue') },
      { path: 'systems', name: 'systems', component: () => import(/* webpackChunkName: "systems" */ '../pages/systems/SystemsList.vue') },
  { path: 'spaces/:id', name: 'space-edit', component: SpaceEdit, props: true },
      { path: 'equipment/:id', name: 'equipment-edit', component: EquipmentEdit, props: true },
      { path: 'systems/:id', name: 'system-edit', component: SystemEdit, props: true },
    { path: 'templates', name: 'templates', component: () => import(/* webpackChunkName: "templates" */ '../pages/templates/TemplatesList.vue') },
    { path: 'templates/:id', name: 'template-edit', component: TemplateEdit, props: true },
      { path: 'documents', name: 'documents', component: () => import('../pages/documents/Documents.vue') },
      { path: 'projects', name: 'projects', component: () => import('../pages/projects/ProjectsList.vue') },
      { path: 'tasks', name: 'tasks', component: () => import('../pages/tasks/TasksList.vue') },
      { path: 'tasks/:id', name: 'task-edit', component: () => import('../pages/tasks/TaskEdit.vue'), props: true },
      { path: 'projects/edit/:id?', name: 'project-settings', component: ProjectEdit },
      // Cx Final Report — one per project (ASHRAE G0 §7.2.15 + §8.2.5).
      // The route lives under /app so it shares the DashboardLayout chrome.
      // :id is the project id (matches the existing project-settings pattern).
      { path: 'projects/:id/final-report', name: 'final-report', component: () => import('../pages/projects/FinalReport.vue'), props: true },
      // Custom report composer (Phase 7) — project-shared block-based reports.
      { path: 'reports/custom', name: 'custom-reports', component: () => import('../pages/reports/ReportComposer.vue') },
      { path: 'admin/webhooks', name: 'admin-webhooks', component: WebhookEvents, meta: { adminOnly: true } },
  { path: 'admin/roles', name: 'admin-roles', component: AdminRoles, meta: { adminOnly: true } },
        { path: 'admin', name: 'admin', component: AdminDashboard, meta: { adminOnly: true } },
        { path: 'admin/users', name: 'admin-users', component: AdminUsers, meta: { adminOnly: true } },
        { path: 'admin/audit', name: 'admin-audit', component: () => import('../pages/admin/Audit.vue'), meta: { adminOnly: true } },
        { path: 'admin/users/:id', name: 'admin-users-edit', component: () => import('../pages/admin/UserEdit.vue'), meta: { adminOnly: true }, props: true },
        { path: 'admin/projects', name: 'admin-projects', component: AdminProjects, meta: { adminOnly: true } },
        { path: 'admin/projects/:id', name: 'admin-projects-edit', component: () => import('../pages/admin/ProjectEdit.vue'), meta: { adminOnly: true }, props: true },
        { path: 'admin/templates', name: 'admin-templates', component: AdminTemplates, meta: { adminOnly: true } },
        { path: 'admin/templates/:id', name: 'admin-templates-edit', component: () => import('../pages/admin/TemplateEdit.vue'), meta: { adminOnly: true }, props: true },
        { path: 'admin/templates/task-templates', name: 'admin-task-templates', component: AdminTaskTemplates, meta: { adminOnly: true } },
        { path: 'admin/templates/task-templates/:id', name: 'admin-task-templates-edit', component: AdminTaskTemplateEdit, meta: { adminOnly: true }, props: true },
        { path: 'admin/assistant-articles', name: 'admin-assistant-articles', component: AdminAssistantArticles, meta: { adminOnly: true } },
        { path: 'admin/billing', name: 'admin-billing', component: AdminBilling, meta: { adminOnly: true } },
      { path: 'profile', name: 'profile', component: Profile },
    ]
  },
  // Billing portal return URL — Stripe redirects here after the customer closes the portal
  { path: '/account/billing-return', name: 'billing-return', component: BillingReturn, meta: { requiresAuth: true } },
  // Fallback to homepage; avoid redirecting to non-existent /home
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition
    if (to.hash) {
      return {
        el: to.hash,
        top: 64, // clear the sticky header
        behavior: 'smooth',
      }
    }
    return { top: 0, behavior: 'smooth' }
  },
})

// Canonical-host redirect.
//
// cxma.io / cxma.ai (plus their www subdomains) are marketing-only hosts.
// They show the public HomePage / Pricing pages directly. Anything else —
// /login, /register, /app/*, /account/* — bounces the visitor to the
// canonical app host so auth cookies live in one place and we never end up
// with three valid app URLs floating around.
const MARKETING_HOSTS = new Set([
  'cxma.io', 'www.cxma.io',
  'cxma.ai', 'www.cxma.ai',
])
const CANONICAL_APP_HOST = 'app.cxma.io'
const PUBLIC_MARKETING_ROUTE_NAMES = new Set(['home', 'pricing'])

function redirectUrlForCanonicalAppHost(to) {
  if (typeof window === 'undefined') return null
  const host = String(window.location.hostname || '').toLowerCase()
  if (!MARKETING_HOSTS.has(host)) return null
  // Public marketing pages: stay on the marketing host.
  const name = to.name ? String(to.name) : ''
  if (PUBLIC_MARKETING_ROUTE_NAMES.has(name)) return null
  // Anything else: hop over to app.cxma.io and preserve the path/query/hash.
  return `https://${CANONICAL_APP_HOST}${to.fullPath}`
}

router.beforeEach(async (to, from) => {
  // Bounce to the canonical app host BEFORE any auth/gating logic runs.
  // Using location.replace so the browser actually navigates to the new
  // origin (the SPA can't move you across hostnames on its own).
  const canonicalUrl = redirectUrlForCanonicalAppHost(to)
  if (canonicalUrl) {
    window.location.replace(canonicalUrl)
    return false
  }

  const auth = useAuthStore()
  const projectStore = useProjectStore()
  const ui = useUiStore()
  // wait briefly for auth bootstrap to complete so guards don't flash unauthenticated
  try { if (typeof auth.waitForAuthReady === 'function') await auth.waitForAuthReady(8000) } catch (e) { /* ignore auth bootstrap timeout */ }

  if (to.meta.requiresAuth && !auth.isAuthenticated) {
    // Unauthenticated users visiting app routes: send to homepage; login retains redirect
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.name === 'register' && to.query.invite) {
    rememberInviteToken(to.query.invite)
    if (auth.isAuthenticated) return INVITATIONS_ROUTE
  }
  if (to.meta.guestOnly && auth.isAuthenticated) {
    return startLocation(auth.user)
  }
  // Opening the app by its plain address leads to the person's start page.
  if (from === START_LOCATION && to.fullPath === '/app' && isFreshVisit()) {
    const start = startLocation(auth.user)
    if (start.name !== to.name) return start
  }
  if (to.meta.adminOnly) {
    const r = auth.user?.role
    const allowed = r === 'admin' || r === 'globaladmin' || r === 'superadmin'
    if (!allowed) return { name: 'dashboard' }
  }

  // Feature gating based on project subscription features
  const featureRouteMap = {
    spaces: ['spaces', 'space-edit'],
    equipment: ['equipment', 'equipment-edit'],
    templates: ['templates', 'template-edit'],
    activities: ['activities', 'activity-edit'],
    issues: ['issues', 'issue-edit'],
    tasks: ['tasks', 'task-edit'],
    systems: ['systems', 'system-edit'],
  }
  const routeName = to.name ? String(to.name) : ''
  let featureKey = null
  for (const [k, names] of Object.entries(featureRouteMap)) {
    if (names.includes(routeName)) { featureKey = k; break }
  }
  if (featureKey && planKeyOf(projectStore.currentProject)) {
    if (!planIncludes(projectStore.currentProject, featureKey)) {
      const featureName = featureKey.charAt(0).toUpperCase() + featureKey.slice(1)
      ui.showWarning(`${featureName} is not available on your current plan. Upgrade to access it.`, { duration: 4000 })
      return { name: 'project-settings', query: { tab: 'subscription', upgrade: featureKey } }
    }
  }
})

export default router
