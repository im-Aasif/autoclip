<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { api, formatBytes, type Clip, type ExportTask } from '../api'

const props = defineProps<{ jobId: string; clips: Clip[]; locked: boolean }>()
const operation = defineModel<string>('operation', { required: true })
const emit = defineEmits<{ update: [clip: Clip] }>()
const tasks = ref<ExportTask[]>([])
const enqueueErrors = ref<{ clip: Clip; requestId: string; error: string }[]>([])
const queueError = ref('')
const failures = computed(() => tasks.value.filter(t => t.status === 'failed'))
const active = (task: ExportTask) => task.status === 'queued' || task.status === 'running'
const history = computed(() => props.clips.flatMap(clip => clip.exports.map(record => ({ clip, record }))))
const selected = ref('')
const choice = computed(() => history.value.find(h => h.record.id === selected.value))
const dialog = ref<HTMLDialogElement>()
let mounted = true
let epoch = 0
let timer: ReturnType<typeof setTimeout> | undefined
let refreshing = false
const message = (e: unknown) => e instanceof Error ? e.message : String(e)
onScopeDispose(() => { mounted = false; clearTimeout(timer) })
function reconcile(task: ExportTask) {
  const record = task.record
  if (!record) return
  const clip = props.clips.find(c => c.id === task.clip_id)
  if (!clip || clip.exports.some(r => r.id === record.id)) return
  const completed = tasks.value.filter(t => t.clip_id === clip.id && t.record)
  const records = new Map(clip.exports.map(r => [r.id, r]))
  completed.forEach(t => records.set(t.record!.id, t.record!))
  emit('update', { ...clip,
    status: completed.some(t => t.clip_revision === clip.revision) ? 'exported' : clip.status,
    exports: [...records.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)) })
}
function accept(task: ExportTask) {
  tasks.value = [...tasks.value.filter(t => t.id !== task.id), task]
  reconcile(task)
}
async function refresh() {
  if (refreshing) return
  refreshing = true
  clearTimeout(timer)
  const owner = epoch
  try {
    const result = await api.listExportTasks(props.jobId)
    if (!mounted || owner !== epoch) return
    tasks.value = result
    result.forEach(reconcile)
    queueError.value = ''
  } catch (e) { if (mounted) queueError.value = message(e) }
  finally {
    refreshing = false
    if (mounted) timer = setTimeout(refresh, 1000)
  }
}
void refresh()
async function enqueue(clip: Clip, requestId: string) {
  try {
    const task = await api.enqueueExport(clip.id, clip.ratio, clip.caption_style, requestId)
    if (!mounted) return
    accept(task)
    enqueueErrors.value = enqueueErrors.value.filter(e => e.requestId !== requestId)
  } catch (e) {
    if (mounted) enqueueErrors.value = [...enqueueErrors.value.filter(e => e.requestId !== requestId),
      { clip, requestId, error: message(e) }]
  }
}
async function run(targets: Clip[]) {
  if (props.locked || operation.value || !targets.length) return
  operation.value = 'enqueue'
  ++epoch
  try { await Promise.all(targets.map(clip => enqueue(clip, crypto.randomUUID()))) }
  finally { if (mounted) { ++epoch; operation.value = '' } }
}
async function control(task: ExportTask, retry: boolean) {
  if (operation.value) return
  operation.value = 'queue-control'
  ++epoch
  try {
    const result = await (retry ? api.retryExport(task.id) : api.cancelExport(task.id))
    if (mounted) accept(result)
    queueError.value = ''
  } catch (e) { if (mounted) queueError.value = message(e) }
  finally { if (mounted) { ++epoch; operation.value = '' } }
}
async function retryFailed() {
  for (const task of failures.value) await control(task, true)
}
async function retryEnqueue(item: typeof enqueueErrors.value[number]) {
  if (props.locked || operation.value) return
  operation.value = 'enqueue'
  ++epoch
  try { await enqueue(item.clip, item.requestId) }
  finally { if (mounted) { ++epoch; operation.value = '' } }
}
function show(id = history.value[0]?.record.id) {
  selected.value = id
  dialog.value?.showModal()
}
defineExpose({ run, show })

const key = 'autoclip.tiktok.drafts.v1'
const drafts = ref<Record<string, { caption: string; link: string }>>({})
const draft = computed(() => drafts.value[selected.value] ?? { caption: '', link: '' })
const notice = ref('')
const suggestion = ref('')
const generating = ref(false)
try { drafts.value = JSON.parse(localStorage.getItem(key) || '{}') ?? {} } catch { /* storage disabled */ }
function change(field: 'caption' | 'link', value: string) {
  drafts.value[selected.value] = { ...draft.value, [field]: value }
  try { localStorage.setItem(key, JSON.stringify(drafts.value)) }
  catch { notice.value = 'Could not save this draft in your browser.' }
}
async function copy() {
  try { await navigator.clipboard.writeText(draft.value.caption); notice.value = 'Caption copied.' }
  catch { notice.value = 'Copy failed. Select and copy the caption manually.' }
}
async function generate() {
  const item = choice.value
  if (!item) return
  generating.value = true
  try {
    const result = await api.suggestPost(item.record.id)
    if (choice.value?.record.id === item.record.id) suggestion.value = result.text
  } catch (e) { notice.value = e instanceof Error ? e.message : String(e) }
  finally { generating.value = false }
}
</script>

<template>
  <p v-if="queueError" role="status">Could not refresh export queue: {{ queueError }} <button @click="refresh">Refresh exports</button></p>
  <section v-if="tasks.length || enqueueErrors.length" aria-label="Batch export results" class="grid gap-2 my-3" aria-live="polite">
    <h2>Export queue</h2>
    <small>Queued renders continue after you leave or close this tab. Retry uses the saved snapshot; export again to use newer edits.</small>
    <div v-for="task in tasks" :key="task.id">
      <strong>{{ task.title }}</strong> · {{ task.status }} · {{ task.ratio }} · revision {{ task.clip_revision }}
      <p v-if="active(task)">{{ task.stage }} · {{ Math.round(task.progress * 100) }}%{{ task.cancel_requested ? ' · Cancelling…' : '' }}</p>
      <p v-if="task.error" role="alert">{{ task.error }}</p>
      <button v-if="active(task)" :disabled="!!operation || task.cancel_requested" @click="control(task, false)">Cancel export</button>
      <button v-if="task.status === 'failed' || task.status === 'cancelled'" :disabled="!!operation" @click="control(task, true)">Retry export</button>
      <div v-if="task.record" class="flex gap-2 flex-wrap">
        <a :href="task.record.download_url" download>Download</a>
        <a v-if="task.record.subtitle_download_url" :href="task.record.subtitle_download_url" download>Subtitles</a>
        <button @click="show(task.record.id)">Preview</button>
      </div>
    </div>
    <div v-for="item in enqueueErrors" :key="item.requestId">
      <p role="alert">{{ item.clip.title }} · Could not confirm enqueue: {{ item.error }}</p>
      <button :disabled="locked" @click="retryEnqueue(item)">Retry enqueue</button>
    </div>
    <button v-if="failures.length" :disabled="!!operation" @click="retryFailed">Retry failed</button>
  </section>
  <button v-if="history.length" @click="show()">History & publishing ({{ history.length }})</button>
  <dialog ref="dialog" aria-label="Export history" @close="selected = ''; notice = ''; suggestion = ''">
    <button class="float-right" @click="dialog?.close()">Close</button>
    <h2>Export history</h2>
    <label>Exported clip
      <select v-model="selected" @change="notice = ''; suggestion = ''">
        <option v-for="{record, clip} in history" :key="record.id" :value="record.id">
          {{ record.title || clip.title }} · {{ record.ratio }} · {{ record.style }} · {{ new Date(record.created_at).toLocaleString() }}
        </option>
      </select>
    </label>
    <div v-if="choice" class="grid gap-3">
      <video controls :src="choice.record.download_url" style="height:38vh" />
      <a :href="choice.record.download_url" download>Download video · {{ formatBytes(choice.record.size_bytes) }}</a>
      <a v-if="choice.record.subtitle_download_url" :href="choice.record.subtitle_download_url" download>Download subtitles</a>
      <details>
        <summary>Publish to TikTok</summary>
        <p>Download the file and upload it manually. Drafts are stored in this browser.</p>
        <label>Caption<textarea rows="4" :value="draft.caption" @input="change('caption', ($event.target as HTMLTextAreaElement).value)" /></label>
        <small>Suggestions send this export's saved transcript and campaign to your configured provider. Older exports without a snapshot cannot generate suggestions.</small>
        <button :disabled="generating || !choice.record.has_snapshot" @click="generate">Generate caption and hashtags</button>
        <div v-if="suggestion"><p>{{ suggestion }}</p><button @click="change('caption', suggestion); suggestion = ''">Use suggestion (replaces caption)</button></div>
        <button :disabled="!draft.caption" @click="copy">Copy caption</button>
        <a href="https://www.tiktok.com/tiktokstudio/upload" target="_blank" rel="noopener noreferrer">Open TikTok upload</a>
        <label>Published post link<input type="url" :value="draft.link" @input="change('link', ($event.target as HTMLInputElement).value)"></label>
        <p role="status">{{ notice }}</p>
      </details>
    </div>
  </dialog>
</template>
