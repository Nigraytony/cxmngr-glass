<template>
  <header
    ref="header"
    class="sticky top-0 z-30 border-b border-slate-200/60 bg-white/70 shadow-sm backdrop-blur-xl dark:border-slate-700/70 dark:bg-slate-900/70"
    @keydown.esc="closeAndRefocus"
  >
    <div class="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 md:px-6">
      <!-- Logo: mark + word (black mark, word beside) -->
      <div class="flex items-center gap-3">
        <picture>
          <source
            srcset="/brand/logo-2.svg"
            type="image/svg+xml"
          >
          <img
            src="/brand/logo-2.png"
            alt="Cxma logo"
            class="h-8 w-8 object-contain dark:invert"
          >
        </picture>
        <span class="text-lg font-semibold tracking-wide text-slate-900 dark:text-slate-100">Cxma</span>
      </div>

      <!-- Nav -->
      <nav class="hidden items-center gap-7 text-sm text-slate-600 dark:text-slate-300 md:flex">
        <RouterLink
          v-for="link in links"
          :key="link.hash"
          :to="{ path: '/', hash: link.hash }"
          class="hover:text-slate-900 dark:hover:text-white"
        >
          {{ link.label }}
        </RouterLink>
      </nav>

      <!-- Actions -->
      <div class="hidden items-center gap-4 md:flex">
        <RouterLink
          :to="{ name: 'login', query: { redirect: '/app' } }"
          class="text-sm font-medium text-slate-700 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white"
        >
          Log in
        </RouterLink>
        <RouterLink
          :to="{ name: 'register' }"
          class="rounded-xl bg-gradient-to-tr from-sky-500 to-sky-600 px-5 py-2.5 text-sm font-semibold text-white shadow-[0_10px_30px_rgba(56,189,248,0.45)] transition hover:from-sky-600 hover:to-sky-700"
        >
          Get started
        </RouterLink>
      </div>

      <!-- Mobile actions -->
      <div class="flex items-center gap-3 md:hidden">
        <RouterLink
          :to="{ name: 'login', query: { redirect: '/app' } }"
          class="whitespace-nowrap text-sm font-medium text-slate-700 max-[379px]:hidden hover:text-slate-900 dark:text-slate-200 dark:hover:text-white"
        >
          Log in
        </RouterLink>
        <RouterLink
          :to="{ name: 'register' }"
          class="whitespace-nowrap rounded-lg bg-gradient-to-tr from-sky-500 to-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(56,189,248,0.45)]"
        >
          Get started
        </RouterLink>
        <button
          ref="menuButton"
          type="button"
          class="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white/70 p-2.5 text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-200"
          :aria-expanded="open"
          aria-controls="public-menu"
          @click="open = !open"
        >
          <span class="sr-only">{{ open ? 'Close menu' : 'Open menu' }}</span>
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path :d="open ? 'M5 5l14 14M19 5L5 19' : 'M3 6h18M3 12h18M3 18h18'" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Phone menu: lies over the page, so opening it doesn't move anything -->
    <nav
      v-show="open"
      id="public-menu"
      aria-label="Menu"
      class="absolute inset-x-0 top-full border-b border-slate-200 bg-white px-4 py-2 shadow-lg dark:border-slate-700 dark:bg-slate-900 md:hidden"
    >
      <RouterLink
        v-for="link in links"
        :key="link.hash"
        :to="{ path: '/', hash: link.hash }"
        class="block rounded-lg px-3 py-3 text-base font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5"
        @click="open = false"
      >
        {{ link.label }}
      </RouterLink>
      <!-- The smallest phones have no room for this beside the logo -->
      <RouterLink
        :to="{ name: 'login', query: { redirect: '/app' } }"
        class="block rounded-lg px-3 py-3 text-base font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5 min-[380px]:hidden"
      >
        Log in
      </RouterLink>
    </nav>
  </header>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

const links = [
  { label: 'Features', hash: '#features' },
  { label: 'Workflows', hash: '#workflows' },
  { label: 'AI Agent', hash: '#agent' },
  { label: 'Roles', hash: '#roles' },
  { label: 'Pricing', hash: '#pricing' },
]

const header = ref(null)
const menuButton = ref(null)
const open = ref(false)

function closeAndRefocus() {
  if (!open.value) return
  open.value = false
  menuButton.value?.focus()
}

function closeFromOutside(event) {
  if (!header.value?.contains(event.target)) open.value = false
}

onMounted(() => document.addEventListener('pointerdown', closeFromOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeFromOutside))
</script>
