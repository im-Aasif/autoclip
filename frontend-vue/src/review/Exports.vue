<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { api, formatBytes, type Clip, type ExportRecord } from '../../../frontend/src/api'

const props = defineProps<{ clips: Clip[]; locked: boolean }>()
const operation = defineModel<string>('operation', { required: true })
const emit = defineEmits<{ update: [clip: Clip] }>()
type Result = { clip: Clip; state: 'pending' | 'rendering' | 'success' | 'failed'; error?: string; record?: ExportRecord }
const results = ref<Result[]>([])
const failures = computed(() => props.clips.filter(c => c.status === 'kept' && results.value.some(r => r.clip.id === c.id && r.state === 'failed')))
const history = computed(() => props.clips.flatMap(clip => clip.exports.map(record => ({ clip, record }))))
const selected = ref('')
const choice = computed(() => history.value.find(h => h.record.id === selected.value))
const dialog = ref<HTMLDialogElement>()
let mounted = true
onScopeDispose(() => { mounted = false })

async function run(targets: Clip[], retry = false) {
  if (props.locked || operation.value || !targets.length) return
  operation.value = 'export'
  if (!retry) results.value = targets.map(clip => ({ clip, state: 'pending' }))
  else for (const result of results.value) {
    if (targets.some(c => c.id === result.clip.id)) {
      result.state = 'pending'
      result.error = undefined
    }
  }
  try {
    for (const clip of targets) {
      if (!mounted) break
      const result = results.value.find(r => r.clip.id === clip.id)!
      result.state = 'rendering'
      try {
        const record = await api.exportClip(clip.id, clip.ratio, clip.caption_style)
        result.record = record
        result.state = 'success'
        emit('update', { ...clip, status: 'exported', exports: [record, ...clip.exports.filter(r => r.id !== record.id)] })
      } catch (e) {
        result.error = e instanceof Error ? e.message : String(e)
        result.state = 'failed'
      }
    }
  } finally { operation.value = '' }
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
    const result = await api.suggestPost(item.clip.id)
    if (choice.value?.record.id === item.record.id) suggestion.value = result.text
  } catch (e) { notice.value = e instanceof Error ? e.message : String(e) }
  finally { generating.value = false }
}
</script>

<template>
  <section v-if="results.length" aria-label="Batch export results" class="grid gap-2 my-3" aria-live="polite">
    <h2>Export results</h2>
    <div v-for="r in results" :key="r.clip.id">
      <strong>{{ r.clip.title }}</strong> · {{ r.state }}
      <p v-if="r.error" role="alert">{{ r.error }}</p>
      <div v-if="r.record" class="flex gap-2 flex-wrap">
        <a :href="r.record.download_url" download>Download</a>
        <a v-if="r.record.subtitle_download_url" :href="r.record.subtitle_download_url" download>Subtitles</a>
        <button @click="show(r.record.id)">Preview</button>
      </div>
    </div>
    <button v-if="failures.length" :disabled="locked" @click="run(failures, true)">Retry failed</button>
  </section>
  <button v-if="history.length" @click="show()">History & publishing ({{ history.length }})</button>
  <dialog ref="dialog" aria-label="Export history" @close="selected = ''; notice = ''; suggestion = ''">
    <button class="float-right" @click="dialog?.close()">Close</button>
    <h2>Export history</h2>
    <label>Exported clip
      <select v-model="selected" @change="notice = ''; suggestion = ''">
        <option v-for="{record, clip} in history" :key="record.id" :value="record.id">
          {{ clip.title }} · {{ record.ratio }} · {{ record.style }} · {{ new Date(record.created_at).toLocaleString() }}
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
        <small>Suggestions send the current transcript and campaign to your configured provider. They may differ from this export.</small>
        <button :disabled="generating" @click="generate">Generate caption and hashtags</button>
        <div v-if="suggestion"><p>{{ suggestion }}</p><button @click="change('caption', suggestion); suggestion = ''">Use suggestion (replaces caption)</button></div>
        <button :disabled="!draft.caption" @click="copy">Copy caption</button>
        <a href="https://www.tiktok.com/tiktokstudio/upload" target="_blank" rel="noopener noreferrer">Open TikTok upload</a>
        <label>Published post link<input type="url" :value="draft.link" @input="change('link', ($event.target as HTMLInputElement).value)"></label>
        <p role="status">{{ notice }}</p>
      </details>
    </div>
  </dialog>
</template>
