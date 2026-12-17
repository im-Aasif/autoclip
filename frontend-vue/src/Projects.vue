<script setup lang="ts">
import { api, reference, useList } from './shared'
const { items, busy, error, load } = useList(() => api.listJobs())
</script>

<template>
  <main class="px-8 max-w-[1344px] mx-auto">
    <div class="flex items-center gap-3 my-8 flex-wrap">
      <h1 class="mr-auto">Projects</h1>
      <button :disabled="busy" @click="load">Refresh</button>
      <RouterLink class="primary" to="/">New project</RouterLink>
    </div>
    <p v-if="error" role="alert">{{ error }} Check that AutoClip is running on port 8000, then refresh.</p>
    <p v-if="busy" role="status">Loading projects…</p>
    <p v-else-if="!items.length && !error">No projects yet. Start by importing a recording.</p>
    <section v-if="items.length" aria-label="Recent projects">
      <div class="row muted"><strong>Recent sources</strong><div>Status</div><time>Created</time></div>
      <div v-for="job in items" :key="job.id" class="row panel">
        <strong class="truncate pr-4">{{ job.source?.title || job.source?.filename || job.id }}</strong>
        <div class="capitalize">{{ job.status }}</div>
        <time class="muted">{{ new Date(job.created_at).toLocaleString() }}</time>
        <RouterLink v-if="job.status === 'done'" :to="'/jobs/' + job.id + '/clips'"><span>Review →</span></RouterLink>
        <a v-else :href="reference('/jobs/' + job.id)">Progress ↗</a>
      </div>
    </section>
  </main>
</template>
