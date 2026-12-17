<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, reference, useList, type Clip } from './shared'

const props = defineProps<{ jobId: string }>()
const { items, busy, error, load } = useList(async () =>
  (await api.listClips(props.jobId)).sort((a, b) => a.rank - b.rank))
const index = ref(0)
const clip = computed(() => items.value[index.value])
const details = ref(matchMedia('(min-width: 1200px)').matches)

function preview(c: Clip) {
  return api.mediaUrl(props.jobId) + '#t=' + c.start_s + ',' + c.end_s
}
</script>

<template>
  <main v-if="!clip" class="p-8">
    <p v-if="busy" role="status">Loading clips…</p>
    <div v-else-if="error" role="alert">{{ error }} <button @click="load">Retry</button></div>
    <p v-else>No clips found for this project.</p>
  </main>
  <main v-else class="workspace">
    <nav aria-label="Ranked clips" class="panel overflow-auto p-3">
      <h1 class="p-2">Highlights</h1>
      <button v-for="(item, i) in items" :key="item.id" class="cut"
              :aria-pressed="index === i" @click="index = i">
        <small>#{{ item.rank }} · {{ item.duration_s.toFixed(1) }}s · {{ item.status }}</small>
        {{ item.title }}
      </button>
    </nav>
    <section class="stage">
      <div class="flex items-center justify-between">
        <small>Source preview</small>
        <button :aria-expanded="details" @click="details = !details">Details</button>
      </div>
      <video :key="clip.id" :src="preview(clip)" controls playsinline :aria-label="clip.title" />
      <small>{{ clip.start_s.toFixed(1) }} – {{ clip.end_s.toFixed(1) }} seconds</small>
    </section>
    <aside v-if="details" class="panel p-5 overflow-auto">
      <button class="float-right" @click="details = false">Close</button>
      <h2 class="font-bold py-2">Details</h2>
      <h3 class="mt-6 muted">Opening</h3>
      <p>{{ clip.hook }}</p>
      <h3 class="mt-6 muted">Why this clip</h3>
      <p>{{ clip.reason }}</p>
      <p v-if="clip.visual_review_required" class="mt-6">Visual check: {{ clip.visual_review_status }}</p>
    </aside>
    <footer class="flex items-center gap-4 px-5 border-t">
      <strong class="truncate mr-auto">{{ clip.title }}</strong>
      <a class="primary" :href="reference($route.fullPath)">Open full review ↗</a>
    </footer>
  </main>
</template>
