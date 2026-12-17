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
  <header class="flex items-center px-6 gap-6 h-14 border-b">
    <RouterLink to="/projects" class="font-bold text-lg">Auto<span>Clip</span></RouterLink>
    <RouterLink to="/projects">Projects</RouterLink>
    <RouterLink to="/">New</RouterLink>
    <RouterLink v-if="campaignEnabled" to="/campaigns">Campaigns</RouterLink>
    <RouterLink class="ml-auto" to="/settings">Settings</RouterLink>
  </header>
  <RouterView :key="$route.path" />
</template>
