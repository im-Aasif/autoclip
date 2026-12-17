<script setup lang="ts">
import { computed, onUnmounted, reactive, ref } from 'vue'
import { readSettings } from './useSettings'
import { useRouter } from 'vue-router'
import { api, reference, useList, type JobSettingsOverrides } from './shared'

const router = useRouter()
const providers = useList(api.providerStatus)
const enabled = ref(false)
const campaigns = useList(async () => {
  enabled.value = (await readSettings()).campaign_features_enabled
  if (!enabled.value) return []
  return (await api.listCampaigns()).filter(c => c.status === 'active')
})
const campaignId = ref('')
const selected = computed(() => campaigns.items.value.find(c => c.id === campaignId.value))
const options = reactive<JobSettingsOverrides>({})
const url = ref('')
const file = ref<File>()
const busy = ref(false)
const error = ref('')
let mounted = true
onUnmounted(() => { mounted = false })

function choose(input?: File) {
  if (busy.value || !input) return
  file.value = input
  url.value = ''
  error.value = ''
}

async function start() {
  if (busy.value || (!file.value && !url.value.trim())) return
  const settings = { ...options }
  const campaign = selected.value?.id
  if (settings.min_duration_s && settings.max_duration_s && settings.min_duration_s > settings.max_duration_s) {
    error.value = 'Minimum length cannot exceed maximum length.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const source = file.value ? await api.uploadSource(file.value) : await api.ingestYouTube(url.value.trim())
    const job = await api.createJob(source.id, settings, campaign)
    if (mounted) await router.push('/jobs/' + job.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Import failed. Try again.'
    busy.value = false
  }
}
</script>

<template>
  <main class="max-w-3xl mx-auto p-6">
    <h1 class="my-5">New project</h1>
    <form @submit.prevent="start">
      <fieldset :disabled="busy" class="grid gap-5">
        <section class="panel rounded-xl p-6 grid gap-4">
          <label class="border border-dashed rounded-lg p-6 text-center cursor-pointer focus-within:ring"
                 @dragover.prevent @drop.prevent="choose($event.dataTransfer?.files[0])">
            <input class="sr-only" type="file" accept="video/*,audio/*"
                   @change="choose(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''">
            <span>{{ file?.name || 'Choose a file or drop it here' }}</span>
          </label>
          <button v-if="file" type="button" @click="file = undefined">Remove file</button>
          <label v-else>YouTube URL
            <input v-model="url" type="url" placeholder="https://www.youtube.com/watch?v=…">
          </label>
        </section>
        <div v-if="campaigns.error.value" role="alert">
          Could not load project settings or campaigns. Check that AutoClip is running on port 8000.
          <button type="button" @click="campaigns.load(); providers.load()">Retry</button>
        </div>
        <section v-else-if="enabled" class="grid gap-2">
          <label>Campaign
            <select v-model="campaignId">
              <option value="">Generic highlights</option>
              <option v-for="c in campaigns.items.value" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <a :href="reference('/campaigns')">Manage campaigns ↗</a>
          <div v-if="selected" class="panel p-4">
            <p>{{ selected.objective }}</p>
            <p>Verify the channel, freshness and footage before use.</p>
            <p v-for="source in selected.source_urls.filter(Boolean)" :key="source">Authorised source: {{ source }}</p>
            <p>Length: {{ selected.min_duration_s ?? 'default' }}–{{ selected.max_duration_s ?? 'default' }} seconds. Project options take priority.</p>
          </div>
        </section>
        <details class="panel rounded-xl p-5">
          <summary class="cursor-pointer">Project options</summary>
          <div class="grid sm:grid-cols-3 gap-4 mt-4">
            <label>Highlight style
              <select v-model="options.profile">
                <option :value="undefined">Standard</option>
                <option value="gaming">Gaming</option><option value="podcast">Podcast</option>
                <option value="educational">Educational</option>
              </select>
            </label>
            <label>Provider
              <select v-model="options.provider">
                <option :value="undefined">Use default</option>
                <option v-for="p in providers.items.value" :key="p.name" :disabled="!p.available" :value="p.name">{{ p.name }}{{ p.available ? '' : ' — unavailable' }}</option>
              </select>
              <small v-if="providers.error.value">Provider list unavailable</small>
            </label>
            <label>Whisper model
              <select v-model="options.whisper_model">
                <option :value="undefined">Use default</option>
                <option v-for="model in ['tiny','base','small','medium','large-v3']" :key="model">{{ model }}</option>
              </select>
            </label>
            <label v-for="(label, key) in { max_clips: 'Max clips', min_duration_s: 'Min length (s)', max_duration_s: 'Max length (s)' }" :key="key">
              {{ label }}
              <input type="number" placeholder="Default" :min="key === 'max_clips' ? 1 : 5" :max="key === 'max_clips' ? 50 : 300"
                     :value="options[key]" @input="options[key] = ($event.target as HTMLInputElement).valueAsNumber || undefined">
            </label>
            <label class="sm:col-span-3"><input v-model="options.diarization" :false-value="undefined" type="checkbox"> Identify multiple speakers</label>
          </div>
        </details>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy || (!file && !url.trim())">{{ busy ? 'Importing…' : 'Find highlights' }}</button>
      </fieldset>
    </form>
  </main>
</template>

<style scoped>
select, input[type=url], input[type=number] {
  display: block;
  width: 100%;
  margin-top: 6px;
  background: var(--canvas);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px;
}
button:disabled { opacity: .55; cursor: default; }
</style>
