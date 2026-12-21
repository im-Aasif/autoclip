<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, formatDuration, type Job } from './api'
import { useList } from './shared'

const { items, busy, error, load } = useList(() => api.listJobs())
const labels = { done: 'Ready', running: 'Processing', queued: 'Processing', failed: 'Failed', cancelled: 'Cancelled' }
const filters = ['All projects', 'Ready', 'Processing', 'Failed', 'Cancelled']
const active = ref(filters[0])
const search = ref('')
const missing = ref(new Set<string>())
const name = (job: Job) => job.source?.title || job.source?.filename || job.id
const visible = computed(() => {
  const query = search.value.trim().toLowerCase()
  return items.value.filter(job => (active.value === filters[0] || active.value === labels[job.status]) &&
    [name(job), job.source?.filename, job.campaign?.name, job.id].some(s => s?.toLowerCase().includes(query)))
})
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
async function refresh() {
  await load()
  missing.value.clear()
}
</script>

<template>
  <main class="projects">
    <div class="flex items-center gap-3 flex-wrap">
      <div class="mr-auto"><h1>Projects</h1><p class="muted">Recent recordings and clips on this computer</p></div>
      <button :disabled="busy" @click="refresh"><i aria-hidden="true">↻</i> Refresh</button>
      <RouterLink class="primary" to="/"><i aria-hidden="true">＋</i> New project</RouterLink>
    </div>
    <div class="tools flex gap-1 items-center flex-wrap mt-8 mb-4">
      <button v-for="filter in filters" :key="filter" :aria-pressed="active === filter" @click="active = filter">{{ filter }}</button>
      <input v-model="search" type="search" class="ml-auto" placeholder="Search recent recordings" aria-label="Search recordings">
    </div>
    <p v-if="error" role="alert">{{ error }} Check that AutoClip is running on port 8000, then refresh.</p>
    <p v-if="busy" role="status">Loading projects…</p>
    <p v-else-if="!items.length && !error">No projects yet. Start by importing a recording.</p>
    <section v-if="items.length" aria-label="Recent projects" class="panel rounded-xl border overflow-hidden">
      <div class="row labels"><div>Recording</div><div>Status</div><div class="created">Created</div></div>
      <div v-for="job in visible" :key="job.id" class="row">
        <div class="flex gap-4 items-center min-w-0 pr-4">
          <div class="thumb" aria-hidden="true">
            <img v-if="job.source?.has_video && job.status !== 'queued' && !missing.has(job.id)" loading="lazy"
                 :src="api.thumbnailUrl(job.id)" alt="" @error="missing.add(job.id)">
            <div v-else>{{ job.source?.has_video ? '▶' : '♫' }}</div>
          </div>
          <div class="min-w-0">
            <strong class="block truncate" :title="name(job)">{{ name(job) }}</strong>
            <small v-if="job.parent_job_id" class="block truncate">Regenerated selection · {{ job.id }}</small>
            <small class="block truncate">{{ job.campaign?.name || (job.source?.type === 'youtube' ? 'YouTube' : 'Local file') }}<template v-if="job.source?.duration_s"> · {{ formatDuration(job.source.duration_s) }}</template></small>
          </div>
        </div>
        <div class="badge" :class="job.status">{{ job.status === 'queued' ? 'Queued' : labels[job.status] }}</div>
        <time class="created" :datetime="job.created_at">{{ job.created_at ? date.format(new Date(job.created_at)) : '—' }}</time>
        <RouterLink v-if="job.status === 'done'" :to="'/jobs/' + job.id + '/clips'">Review →</RouterLink>
        <RouterLink v-else :to="'/jobs/' + job.id">Progress →</RouterLink>
      </div>
      <p v-if="!visible.length" class="p-6 muted" role="status">No matching recordings.</p>
    </section>
  </main>
</template>

<style scoped>
.projects { width: min(1280px, 100% - 64px); margin: 48px auto; }
h1 { font-size: 29px; letter-spacing: -1px; }
i { font-style: normal; margin-right: 4px; }
.tools button { border-color: transparent; padding: 7px 12px; font-size: 13px; color: var(--muted); }
.tools [aria-pressed=true] { color: white; background: #292d31; }
input { padding: 10px 14px; background: var(--panel); border: 1px solid var(--line); width: 240px; border-radius: 8px; }
.row { display: grid; align-items: center; grid-template-columns: minmax(0,1fr) 144px 184px 104px; padding: 16px 20px; }
.row + .row { border-top: 1px solid var(--line); }
.labels { background: #1d2024; padding-block: 12px; font-size: 12px; color: var(--muted); font-weight: 600; }
.row a { color: var(--accent); justify-self: end; font-weight: 550; }
.row a:hover { text-decoration: underline; }
.thumb { width: 94px; height: 54px; flex: none; overflow: hidden; display: grid; place-items: center; background: linear-gradient(135deg,#32484b,#252f3a); border-radius: 6px; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.running,.queued { background: #203045; color: #a0caff; }
.failed { background: #3a2728; color: #ffb1a3; }
@media (max-width: 899px) {
  .projects { width: calc(100% - 32px); margin: 24px auto; }
  .row { grid-template-columns: minmax(0,1fr) auto; gap: 8px; padding: 14px; }
  .thumb,.created { display: none; }
  input { width: 100%; margin-top: 6px; }
  .row a { grid-column: 2; }
}
</style>
