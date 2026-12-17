<script setup lang="ts">
import { reference } from './shared'
</script>

<template>
  <header class="flex items-center px-6 gap-6 h-14 border-b">
    <RouterLink to="/projects" class="font-bold text-lg">Auto<span>Clip</span></RouterLink>
    <RouterLink to="/projects">Projects</RouterLink>
    <a class="ml-auto" :href="reference('/settings')">Settings ↗</a>
  </header>
  <RouterView :key="$route.path" />
</template>
