<template>
  <div class="flex min-h-screen flex-col bg-gradient-to-b from-slate-50 via-white to-slate-50 text-slate-900 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 dark:text-slate-100">
    <PublicHeader />
    <main class="mx-auto w-full max-w-4xl flex-1 px-6 py-12 md:py-16">
      <RouterLink
        v-if="auth.isAuthenticated"
        :to="{ name: 'dashboard' }"
        class="mb-6 inline-block text-sm font-medium text-sky-700 hover:underline dark:text-sky-300"
      >
        ← Back to the app
      </RouterLink>
      <div class="flex flex-wrap items-center gap-3">
        <h1 class="text-3xl font-semibold tracking-tight sm:text-4xl">
          CxMA for desktop
        </h1>
        <span class="rounded-full border border-amber-500/50 bg-amber-100 px-3 py-0.5 text-sm font-semibold text-amber-900 dark:bg-amber-400/15 dark:text-amber-200">Beta</span>
      </div>
      <p class="mt-4 max-w-2xl text-lg text-slate-600 dark:text-slate-300">
        Take a project into the field without a connection. Check it out, record your work offline, and check it back in when you're online again.
      </p>

      <section
        aria-labelledby="beta-heading"
        class="mt-8 rounded-2xl border border-amber-500/40 bg-amber-50 p-5 dark:bg-amber-400/10"
      >
        <h2
          id="beta-heading"
          class="font-semibold text-amber-900 dark:text-amber-100"
        >
          This app is still in beta
        </h2>
        <ul class="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-950 dark:text-amber-50/90">
          <li>We're still testing and improving it, so you may run into problems.</li>
          <li>Try it on a small job first, and check your work in often.</li>
          <li>After each check-in, confirm on the website that everything arrived.</li>
          <li>
            If something goes wrong, tell us at
            <a
              class="font-medium underline"
              :href="`mailto:${SUPPORT_EMAIL}?subject=CxMA%20desktop%20beta`"
            >{{ SUPPORT_EMAIL }}</a>.
          </li>
        </ul>
      </section>

      <p
        v-if="!system"
        class="mt-8 text-sm text-slate-600 dark:text-slate-300"
      >
        The app runs on Mac and Windows computers. Open this page on the one you want to install it on.
      </p>
      <div class="mt-8 grid gap-5 md:grid-cols-2">
        <section
          v-for="key in order"
          :key="key"
          :aria-labelledby="`${key}-heading`"
          :class="[
            'flex flex-col rounded-2xl border bg-white p-6 shadow-sm dark:bg-slate-900',
            key === system ? 'border-sky-500 ring-1 ring-sky-500' : 'border-slate-200 dark:border-slate-700',
          ]"
        >
          <div class="flex items-baseline justify-between gap-3">
            <h2
              :id="`${key}-heading`"
              class="text-xl font-semibold"
            >
              {{ DESKTOP_DOWNLOADS[key].label }}
            </h2>
            <span
              v-if="key === system"
              class="text-xs font-medium text-sky-700 dark:text-sky-300"
            >Your computer</span>
          </div>
          <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Version {{ DESKTOP_VERSION }} · {{ DESKTOP_DOWNLOADS[key].needs }}
          </p>
          <a
            :href="DESKTOP_DOWNLOADS[key].url"
            :class="[
              'mt-5 rounded-xl px-5 py-2.5 text-center text-sm font-semibold transition',
              key === system || !system
                ? 'bg-sky-700 text-white hover:bg-sky-800'
                : 'border border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800',
            ]"
          >
            Download for {{ DESKTOP_DOWNLOADS[key].label }}
          </a>
          <h3 class="mt-6 text-sm font-semibold">
            To install
          </h3>
          <ol class="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-slate-600 dark:text-slate-300">
            <li
              v-for="step in STEPS[key]"
              :key="step"
            >
              {{ step }}
            </li>
          </ol>
        </section>
      </div>

      <section class="mt-10 space-y-6 text-sm text-slate-600 dark:text-slate-300">
        <div>
          <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
            Getting started
          </h2>
          <p class="mt-1">
            Log in with your usual account while you're online. A project admin or CxA can then turn on offline mode for that computer in Project Settings, which adds the check-out and check-in buttons to the sidebar.
          </p>
        </div>
        <div>
          <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
            Updating
          </h2>
          <p class="mt-1">
            The app doesn't update itself yet. Check in any offline work, quit the app, then download the new version here and install it over the old one.
          </p>
        </div>
      </section>
    </main>
    <PublicFooter />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import PublicFooter from '../components/public/PublicFooter.vue'
import PublicHeader from '../components/public/PublicHeader.vue'
import { useAuthStore } from '../stores/auth'
import { SUPPORT_EMAIL } from '../utils/contact'
import { DESKTOP_DOWNLOADS, DESKTOP_VERSION, detectSystem, type DesktopSystem } from '../utils/desktopRelease'

const auth = useAuthStore()
const system = detectSystem(navigator.userAgent, navigator.maxTouchPoints)
const order = computed<DesktopSystem[]>(() => (system === 'mac' ? ['mac', 'windows'] : ['windows', 'mac']))

const STEPS: Record<DesktopSystem, string[]> = {
  mac: [
    'Open the downloaded file and drag CxMA to Applications.',
    'Open CxMA. macOS will say it can\'t verify the app, because the beta isn\'t registered with Apple yet. Close that message.',
    'Go to System Settings → Privacy & Security, find the note about CxMA and click Open Anyway. You only need to do this once per version.',
  ],
  windows: [
    'Open the downloaded file and follow the steps.',
    'If Windows shows a blue "protected your PC" message, click More info and check that the publisher is Energy Management Consulting, LLC. Then click Run anyway.',
  ],
}
</script>
