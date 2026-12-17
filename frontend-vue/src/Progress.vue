<script setup lang="ts">
import { watch } from 'vue'
import { useRouter } from 'vue-router'
import { formatDuration } from '../../frontend/src/api'
import { useJobStream } from './useJobStream'

const props = defineProps<{ jobId: string }>()
const router = useRouter()
const { job, progress, disconnected, loadError, actionError, pending, cancelling, act, refresh } = useJobStream(props.jobId)
const stages = ['prepare', 'transcribe', 'highlights', 'reframe', 'captions', 'export']
watch(() => job.value?.status, (status, _, cleanup) => {
  if (status !== 'done') return
  const timer = setTimeout(() => router.replace(`/jobs/${props.jobId}/clips`), 900)
  cleanup(() => clearTimeout(timer))
})
</script>

<template>
  <main class="max-w-3xl mx-auto p-6 grid gap-5">
    <div v-if="!job && loadError" role="alert">
      <p>{{ loadError }}</p>
      <button @click="refresh">Try again</button>
    </div>
    <p v-else-if="!job" role="status">Loading project…</p>
    <template v-else>
      <div v-if="disconnected" role="status">
        Live updates disconnected. Checking periodically…
        <button @click="refresh">Check now</button>
      </div>
      <section class="panel rounded-xl p-6">
        <div class="flex items-center justify-between">
          <span class="capitalize" role="status">{{ job.status }}</span>
          <strong>{{ Math.round(job.progress * 100) }}%</strong>
        </div>
        <h1 class="my-2">{{ job.source?.title || job.source?.filename || 'Untitled project' }}</h1>
        <small v-if="job.source">{{ formatDuration(job.source.duration_s) }} · {{ job.provider }}</small>
        <progress class="w-full my-4" aria-label="Overall progress" :value="job.progress" max="1" />
        <p v-if="progress">{{ progress.message }} · {{ Math.round(progress.stage_progress * 100) }}%</p>
        <ol class="mt-4">
          <li v-for="stage in stages" :key="stage" class="flex justify-between py-3 border-t capitalize"
              :aria-current="stage === job.current_stage && job.status === 'running' ? 'step' : undefined">
            {{ stage }}
            <span v-if="stage === job.current_stage && job.status === 'running'">Running</span>
            <small v-else-if="job.stage_timings?.[stage] != null">{{ job.stage_timings[stage].toFixed(1) }} s</small>
          </li>
        </ol>
        <small v-if="job.elapsed_s != null">Elapsed: {{ formatDuration(job.elapsed_s) }}</small>
      </section>
      <p v-for="warning in job.warnings" :key="warning">{{ warning }}</p>
      <p v-if="job.error" role="alert">{{ job.error }}</p>
      <p v-if="actionError" role="alert">{{ actionError }}</p>
      <div class="flex items-center justify-between">
        <RouterLink to="/projects">Back to projects</RouterLink>
        <RouterLink v-if="job.status === 'done'" class="primary" :to="`/jobs/${job.id}/clips`">Review clips</RouterLink>
        <button v-else-if="job.status === 'cancelled' || job.status === 'failed'" class="primary" :disabled="!!pending" @click="act('retry')">
          {{ pending === 'retry' ? 'Retrying…' : 'Retry' }}
        </button>
        <button v-else :disabled="!!pending || cancelling" @click="act('cancel')">
          {{ pending === 'cancel' || cancelling ? 'Cancelling…' : 'Cancel' }}
        </button>
      </div>
    </template>
  </main>
</template>

<style scoped>
progress { accent-color: var(--accent); }
</style>
