<script setup lang="ts">
import { useRouter } from 'vue-router'
import { campaignEnabled, readSettings } from './useSettings'

// Direct links to Projects and Review don't otherwise load settings.
const router = useRouter()
void router.isReady().then(() => {
  if (!['/', '/settings', '/campaigns'].includes(router.currentRoute.value.path)) {
    void readSettings().catch(() => {})
  }
})
</script>

<template>
  <header class="masthead">
    <RouterLink to="/projects" class="brand">
      <svg viewBox="0 0 32 32" width="27" height="27" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="var(--accent)" />
        <path fill="#12342b" d="M8 7h6l-3 18H5zm9 1 10 8-13 8z" />
      </svg>
      AutoClip
    </RouterLink>
    <RouterLink to="/projects">Projects</RouterLink>
    <RouterLink v-if="$route.path.endsWith('/clips')" :to="$route.path">Review</RouterLink>
    <RouterLink to="/">New</RouterLink>
    <RouterLink v-if="campaignEnabled" to="/campaigns">Campaigns</RouterLink>
    <RouterLink class="ml-auto" to="/settings">Settings</RouterLink>
  </header>
  <RouterView :key="$route.path" />
</template>
