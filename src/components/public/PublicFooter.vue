<template>
  <footer class="border-t border-slate-200/70 bg-white/80 text-xs text-slate-500 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/80 dark:text-slate-400">
    <div class="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 md:flex-row md:items-center md:justify-between md:px-6">
      <!-- Branding: logo mark + word -->
      <div class="flex items-center gap-3">
        <picture>
          <source
            srcset="/brand/logo-2.svg"
            type="image/svg+xml"
          >
          <img
            src="/brand/logo-2.png"
            alt="Cxma logo"
            class="h-6 w-6 object-contain dark:invert"
          >
        </picture>
        <span class="font-semibold text-slate-900 dark:text-slate-100">Cxma</span>
      </div>

      <!-- Footer links -->
      <div class="flex flex-wrap gap-4 md:gap-6">
        <RouterLink
          to="/"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Product
        </RouterLink>
        <RouterLink
          :to="{ path: '/', hash: '#features' }"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Workflows
        </RouterLink>
        <RouterLink
          :to="{ path: '/', hash: '#roles' }"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Roles
        </RouterLink>
        <RouterLink
          :to="{ path: '/', hash: '#pricing' }"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Pricing
        </RouterLink>
        <RouterLink
          :to="{ name: 'download' }"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Desktop app (beta)
        </RouterLink>
        <RouterLink
          :to="{ name: 'privacy' }"
          class="hover:text-slate-700 dark:hover:text-slate-200"
        >
          Privacy
        </RouterLink>
      </div>

      <!-- Copyright -->
      <p class="text-[0.7rem]">
        © {{ year }} Cxma. All rights reserved.
      </p>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'

const year = new Date().getFullYear()
</script>
