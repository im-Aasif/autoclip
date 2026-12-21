<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { api, formatTimecode, type Clip, type Job, type TranscriptPage, type TranscriptPreview } from '../api'

const props = defineProps<{ job: Job; locked: boolean }>()
const operation = defineModel<string>('operation', { required: true })
const emit = defineEmits<{ created: [clip: Clip]; open: [] }>()
const router = useRouter()
const dialog = ref<HTMLDialogElement>()
const mode = ref<'transcript' | 'regenerate'>('transcript')
const page = shallowRef<TranscriptPage>()
const preview = shallowRef<TranscriptPreview>()
const first = ref(0), last = ref(0), title = ref('')
const edge = ref<'start' | 'end'>('start')
const profile = ref(''), provider = ref('')
const minimum = ref<number>(), maximum = ref<number>(), count = ref<number>()
const error = ref('')
const video = ref<HTMLVideoElement>()
const busy = computed(() => !!operation.value)
let requestId = crypto.randomUUID()
let regenerationId = crypto.randomUUID()
let alive = true
watch([first, last, title], () => { preview.value = undefined; requestId = crypto.randomUUID() })
watch([profile, provider, minimum, maximum, count], () => { regenerationId = crypto.randomUUID() })
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
function warn(event: BeforeUnloadEvent) {
  if (!dialog.value?.open) return
  event.preventDefault(); event.returnValue = ''
}
function guard() {
  if (!dialog.value?.open) return true
  error.value = 'Close this dialog before leaving. Your range and options have not been saved.'
  return false
}
onBeforeRouteLeave(guard)
onBeforeRouteUpdate(guard)
window.addEventListener('beforeunload', warn)
onScopeDispose(() => { alive = false; window.removeEventListener('beforeunload', warn) })
async function open(value: typeof mode.value) {
  if (props.locked) return
  emit('open')
  mode.value = value
  error.value = ''
  dialog.value?.showModal()
  if (value === 'transcript' && !page.value) await load(0)
}
async function load(offset: number) {
  operation.value = 'transcript'
  error.value = ''
  preview.value = undefined
  try {
    const result = await api.getTranscript(props.job.id, offset)
    if (!alive) return
    if (page.value && page.value.revision !== result.revision) { first.value = last.value = 0 }
    page.value = result
  } catch (e) { if (alive) error.value = message(e) }
  finally { if (alive) operation.value = '' }
}
function choose(index: number) {
  if (edge.value === 'start') { first.value = index; last.value = Math.max(last.value, index); edge.value = 'end' }
  else { last.value = index; edge.value = 'start' }
}
function payload() {
  return { transcript_revision: page.value!.revision, start_word: first.value,
    end_word: last.value, title: title.value, request_id: requestId }
}
async function inspect() {
  if (!page.value || busy.value) return
  operation.value = 'transcript-preview'
  error.value = ''
  try { const result = await api.previewTranscriptClip(props.job.id, payload()); if (alive) preview.value = result }
  catch (e) { if (alive) error.value = message(e) }
  finally { if (alive) operation.value = '' }
}
async function create() {
  if (!preview.value || busy.value) return
  operation.value = 'manual-clip'
  error.value = ''
  try {
    const result = await api.createTranscriptClip(props.job.id, payload())
    if (!alive) return
    video.value?.pause()
    emit('created', result)
    preview.value = undefined
    dialog.value?.close()
    requestId = crypto.randomUUID()
  } catch (e) { if (alive) error.value = message(e) }
  finally { if (alive) operation.value = '' }
}
async function regenerate() {
  if (busy.value) return
  operation.value = 'regenerate'
  error.value = ''
  try {
    const result = await api.regenerate(props.job.id, { request_id: regenerationId,
      ...(profile.value ? { profile: profile.value } : {}), ...(provider.value ? { provider: provider.value } : {}),
      ...(Number(minimum.value) > 0 ? { min_duration_s: Number(minimum.value) } : {}),
      ...(Number(maximum.value) > 0 ? { max_duration_s: Number(maximum.value) } : {}),
      ...(Number(count.value) > 0 ? { max_clips: Number(count.value) } : {}) })
    if (!alive) return
    dialog.value?.close()
    operation.value = ''
    await router.push(`/jobs/${result.id}`)
  } catch (e) { if (alive) error.value = message(e) }
  finally { if (alive) operation.value = '' }
}
function close() {
  if (busy.value) return
  video.value?.pause()
  preview.value = undefined
  dialog.value?.close()
}
function play() {
  if (video.value && preview.value && (video.value.currentTime < preview.value.start_s || video.value.currentTime >= preview.value.end_s)) video.value.currentTime = preview.value.start_s
}
</script>

<template>
  <div class="flex gap-2 flex-wrap">
    <button :disabled="locked || ['running','queued'].includes(job.status)" @click="open('transcript')">Create from transcript</button>
    <button :disabled="locked || ['running','queued'].includes(job.status)" @click="open('regenerate')">Regenerate selection</button>
  </div>
  <dialog ref="dialog" :aria-label="mode === 'transcript' ? 'Create transcript clip' : 'Regenerate selection'" @cancel.prevent="close">
    <h2>{{ mode === 'transcript' ? 'Create transcript clip' : 'Regenerate selection' }}</h2>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy" role="status">{{ mode === 'regenerate' ? 'Saving a separate selection…' : 'Working…' }}</p>
    <template v-if="mode === 'transcript'">
      <p>Use original transcript word IDs (inclusive). New clips are appended; reviewed clips, caption edits and exports stay unchanged.</p>
      <button :disabled="busy" @click="load(page?.offset || 0)">Reload transcript</button>
      <template v-if="page">
        <p>{{ page.total }} words · Saved hard limits: {{ page.min_duration_s }}–{{ page.max_duration_s }}s</p>
        <div class="flex gap-2 my-3" role="group" aria-label="Word selection edge">
          <button :aria-pressed="edge === 'start'" :disabled="busy" @click="edge = 'start'">Choose start word</button>
          <button :aria-pressed="edge === 'end'" :disabled="busy" @click="edge = 'end'">Choose end word</button>
        </div>
        <div class="transcript" aria-label="Source transcript">
          <button v-for="word in page.words" :key="word.index" :disabled="busy" :aria-label="`Word ${word.index}: ${word.text}`"
                  :aria-pressed="word.index >= first && word.index <= last" @click="choose(word.index)">
            <small>{{ word.index }}</small> {{ word.text }}
          </button>
        </div>
        <div class="flex gap-2 my-3">
          <button :disabled="busy || page.offset === 0" @click="load(Math.max(0, page.offset - 150))">Previous words</button>
          <button :disabled="busy || page.offset + 150 >= page.total" @click="load(page.offset + 150)">Next words</button>
        </div>
        <label>Start word ID<input v-model.number="first" type="number" min="0" :max="page.total - 1" :disabled="busy"></label>
        <label>End word ID<input v-model.number="last" type="number" min="0" :max="page.total - 1" :disabled="busy"></label>
        <label>Clip title (optional)<input v-model="title" maxlength="200" :disabled="busy"></label>
        <button :disabled="busy || last < first" @click="inspect">Preview transcript range</button>
      </template>
      <div v-if="preview" class="my-3">
        <p>{{ formatTimecode(preview.start_s) }}–{{ formatTimecode(preview.end_s) }} · {{ preview.duration_s.toFixed(1) }}s</p>
        <p>{{ preview.words.map(w => w.text).join(' ') }}</p>
        <video ref="video" controls :src="api.mediaUrl(job.id)" style="width:100%;max-height:30vh" @loadedmetadata="video!.currentTime = preview.start_s"
               @play="play" @timeupdate="video && video.currentTime >= preview.end_s && video.pause()" />
        <small>Source range preview, before crop and captions. Review the created clip before exporting.</small>
      </div>
      <button class="primary" :disabled="busy || !preview" @click="create">Create clip</button>
    </template>
    <template v-else>
      <p>Discover again using a verified copy of the cached original transcript, not caption edits. A separate project selection is created; this selection and its edits/exports are preserved. No retranscription or automatic exports. Your configured provider may send transcript text to the cloud and incur charges.</p>
      <p>Blank options keep this job's saved settings and campaign guidance. Explicit duration overrides remain hard limits.</p>
      <label>Highlight style<select v-model="profile" :disabled="busy"><option value="">Keep saved style</option><option v-for="name in ['standard','gaming','podcast','educational']" :key="name" :value="name">{{ name }}</option></select></label>
      <label>AI provider<select v-model="provider" :disabled="busy"><option value="">Keep saved provider ({{ job.provider }})</option><option v-for="name in ['anthropic','openai','gemini','ollama']" :key="name" :value="name">{{ name }}</option></select></label>
      <label>Minimum duration override (seconds)<input v-model.number="minimum" type="number" min="0.1" step="0.1" :disabled="busy"></label>
      <label>Maximum duration override (seconds)<input v-model.number="maximum" type="number" min="0.1" step="0.1" :disabled="busy"></label>
      <label>Clip count override<input v-model.number="count" type="number" min="1" max="50" :disabled="busy"></label>
      <button class="primary" :disabled="busy" @click="regenerate">Create separate selection</button>
    </template>
    <button :disabled="busy" @click="close">Close without creating</button>
  </dialog>
</template>

<style scoped>
dialog { width: min(94vw, 760px) !important; overflow: auto; background: var(--panel); color: var(--ink); margin: auto; padding: 24px; max-height: 90dvh; border: 1px solid var(--line); border-radius: 12px; }
dialog::backdrop { background: #000a; }
h2 { font-weight: 600; padding-block: 14px 6px; }
label { display: block; margin-block: 6px; }
input, select { width: 100%; background: var(--canvas); padding: 8px; border-radius: 6px; }
[role=alert] { color: #ffbaaa; overflow-wrap: anywhere; }
.transcript { max-height: 28vh; overflow: auto; margin-block: 12px; }
.transcript button { padding: 5px; border: 0; white-space: normal; }
.transcript small { opacity: .6; font-size: 10px; }
.transcript [aria-pressed=true] { background: #20332e; }
</style>
