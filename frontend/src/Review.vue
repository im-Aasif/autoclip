<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { api } from './shared'
import { useReview } from './review/useReview'
import Player from './review/Player.vue'
import TrimBar from './review/TrimBar.vue'
import LayoutEditor from './review/LayoutEditor.vue'
import Exports from './review/Exports.vue'

const props = defineProps<{ jobId: string }>()
const { job, clips, clip, styles, loading, load, operation, error, busy, locked, dirty, layout,
  range, words, savedWords, wordsDirty, transcript, retry, dialog, update, patch, appearance,
  edit, saveWords, saveLayout, select, finish } = useReview(props.jobId)
const player = ref<InstanceType<typeof Player>>()
const exportsPanel = ref<InstanceType<typeof Exports>>()
const time = ref(0)
const quick = ref(false)
const inspector = ref<HTMLElement>()
const details = ref(matchMedia('(min-width: 1200px)').matches)
const kept = computed(() => clips.value.filter(c => c.status === 'kept'))
const media = api.mediaUrl(props.jobId)
const editing = ref(-1)
const wordInput = ref<HTMLInputElement[]>([])
let original = ''
async function startWord(index: number) {
  original = words.value[index].text
  editing.value = index
  await nextTick()
  wordInput.value[0]?.focus()
  wordInput.value[0]?.select()
}
function endWord(index: number, cancel = false) {
  if (editing.value !== index) return
  edit(index, cancel ? original : words.value[index].text.trim() || original)
  editing.value = -1
}
watch(range, () => { editing.value = -1; inspector.value?.scrollTo(0, 0) })
function render(batch: boolean) {
  if (!clip.value || locked.value) return
  error.value = ''
  details.value = true
  exportsPanel.value?.run(batch ? kept.value : [clip.value])
  inspector.value?.scrollTo(0, 0)
}
function shortcut(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || !clip.value || document.querySelector('dialog[open]')) return
  if ((event.target as HTMLElement)?.closest?.('input, textarea, select, button, a, summary, [role=slider], [contenteditable]')) return
  const key = event.key.toLowerCase()
  if (key === ' ') player.value?.toggle()
  else if (key === 'k' || key === 'r') patch(clip.value, { status: key === 'k' ? 'kept' : 'discarded' })
  else if (key === 'arrowdown' || key === 'arrowup') {
    const next = clips.value[clips.value.indexOf(clip.value) + (key === 'arrowdown' ? 1 : -1)]
    if (next) void select(next.id)
  } else return
  event.preventDefault()
}
window.addEventListener('keydown', shortcut)
onScopeDispose(() => window.removeEventListener('keydown', shortcut))
</script>

<template>
  <main v-if="!clip" class="p-8">
    <p v-if="loading" role="status">Loading clips…</p>
    <div v-else-if="error" role="alert">{{ error }} <button @click="load">Retry</button></div>
    <p v-else>No clips found for this project.</p>
  </main>
  <main v-else class="workspace">
    <nav aria-label="Ranked clips" class="panel overflow-auto p-3">
      <h1>Highlights</h1>
      <small>{{ clips.length }} clips · {{ kept.length }} kept</small>
      <button class="w-full my-2" :disabled="locked || !kept.length" @click="render(true)">Export kept</button>
      <ol>
        <li v-for="(item, i) in clips" :key="item.id">
          <button class="cut" :aria-label="`Select clip ${i+1}: ${item.title}`" :aria-pressed="item.id === clip.id" :disabled="busy" @click="select(item.id)">
            <small>#{{ item.rank }} · {{ item.duration_s.toFixed(1) }}s · {{ item.status }}</small>
            <strong>{{ item.title }}</strong>
          </button>
          <div class="flex gap-2 mt-1">
            <button :disabled="locked" :aria-label="`Keep clip ${i+1}: ${item.title}`" @click="patch(item, { status: 'kept' })">Keep</button>
            <button :disabled="locked" :aria-label="`Drop clip ${i+1}: ${item.title}`" @click="patch(item, { status: 'discarded' })">Reject</button>
          </div>
        </li>
      </ol>
    </nav>
    <section class="stage">
      <div>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <button :disabled="locked" @click="quick = !quick">{{ quick ? 'Advanced editing' : 'Quick review' }}</button>
          <button :aria-expanded="details" @click="details = !details">Details</button>
        </div>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="dirty" role="status">Unsaved edits · Save or discard before trimming or exporting.</p>
      </div>
      <Player ref="player" :key="clip.id" v-model:time="time" :clip="clip" :src="media" :words="words" :dirty="wordsDirty"
              :style-info="styles.find(s => s.key === clip?.caption_style)" :layout="layout" />
      <TrimBar v-if="!quick" :key="clip.id" :clip="clip" :duration="job?.source?.duration_s" :words="words" :time="time" :disabled="locked"
               @commit="patch(clip, $event)" @seek="player?.seek($event)" />
      <p v-else class="max-h-24 overflow-auto">{{ clip.reason }}</p>
    </section>
    <aside v-show="details" ref="inspector" class="panel p-4 overflow-auto">
      <button class="float-right" @click="details = false">Close</button>
      <h2>Details</h2>
      <Exports ref="exportsPanel" v-model:operation="operation" :clips="clips" :locked="locked" @update="update" />
      <h3 class="muted mt-4">Opening · Score {{ clip.score }}</h3>
      <p>{{ clip.hook }}</p>
      <template v-if="!quick"><h3 class="muted mt-4">Why this clip</h3><p>{{ clip.reason }}</p></template>
      <p v-for="warning in job?.warnings" :key="warning">{{ warning }}</p>
      <details v-if="job?.campaign">
        <summary>Campaign review: {{ job.campaign.name }}</summary>
        <p>{{ job.campaign.objective }}</p>
        <p v-for="(line, i) in [...job.campaign.requirements, ...job.campaign.restrictions, ...job.campaign.review_checks]" :key="i">{{ line }}</p>
        <p v-for="line in job.campaign.unconfirmed" :key="line">Unconfirmed: {{ line }}</p>
        <p v-for="(tag, platform) in job.campaign.platform_tags" :key="platform">{{ platform }}: {{ tag }}</p>
      </details>
      <p v-if="clip.visual_review_required" class="my-3">Manual review required. Check gameplay, logos and framing. Editing resets this check.</p>
      <label v-if="clip.visual_review_required">Visual check
        <select :value="clip.visual_review_status" :disabled="locked" @change="patch(clip, { visual_review_status: ($event.target as HTMLSelectElement).value as 'pending' | 'reviewed' | 'issue_found' })">
          <option value="pending">Pending</option><option value="reviewed">Reviewed</option><option value="issue_found">Issue found</option>
        </select>
      </label>
      <template v-if="!quick">
        <h2>Aspect ratio</h2>
        <button v-for="ratio in ['9:16','1:1','16:9']" :key="ratio" :aria-pressed="ratio === clip.ratio" :disabled="locked || (!!clip.layout && ratio !== '9:16')" @click="appearance({ ratio })">{{ ratio }}</button>
        <h2>Caption style</h2>
        <small>Source captions are approximate. Preview an export to check the final render.</small>
        <select aria-label="Caption style" :value="clip.caption_style" :disabled="locked" @change="appearance({ caption_style: ($event.target as HTMLSelectElement).value })">
          <option v-for="style in styles" :key="style.key" :value="style.key">{{ style.label }}</option>
        </select>
        <h2>Transcript</h2>
        <p v-if="transcript === 'loading'">Loading…</p>
        <div v-else-if="transcript === 'error'"><p>Could not load the transcript.</p><button @click="retry++">Retry transcript</button></div>
        <p v-else-if="!words.length">No transcript for this clip yet.</p>
        <template v-else>
          <div class="max-h-52 overflow-auto">
            <template v-for="(word, i) in words" :key="i">
              <input v-if="editing === i" ref="wordInput" :value="word.text" aria-label="Caption word" :disabled="busy"
                     @input="edit(i, ($event.target as HTMLInputElement).value)" @blur="endWord(i)" @keydown.enter="endWord(i)" @keydown.esc="endWord(i, true)">
              <button v-else class="word" :disabled="busy" :aria-pressed="time >= word.start && time < word.end" @click="startWord(i)">{{ word.text }}</button>
            </template>
          </div>
          <button :disabled="busy || !wordsDirty" @click="saveWords">Save edits</button>
          <button v-if="wordsDirty" :disabled="busy" @click="words = savedWords">Discard edits</button>
        </template>
        <LayoutEditor v-if="job?.source?.has_video" :key="clip.id" v-model="layout" :clip="clip" :busy="busy" :src="media" @save="saveLayout" />
      </template>
    </aside>
    <footer class="flex items-center gap-2 px-4 border-t">
      <strong class="truncate mr-auto">{{ clip.title }}</strong>
      <button :disabled="locked" @click="patch(clip, { status: 'kept' })">Keep</button>
      <button :disabled="locked" @click="patch(clip, { status: clip.status === 'discarded' ? 'candidate' : 'discarded' })">{{ clip.status === 'discarded' ? 'Restore' : 'Reject' }}</button>
      <button class="primary" :disabled="locked" @click="render(false)">{{ operation === 'export' ? 'Rendering…' : 'Export this clip' }}</button>
    </footer>
    <dialog ref="dialog" aria-label="Unsaved changes" @cancel.prevent="finish('cancel')">
      <p>Save changes before leaving this clip?</p>
      <p v-if="error && dialog?.open" role="alert">{{ error }}</p>
      <div class="flex gap-2 mt-4">
        <button class="primary" :disabled="busy" @click="finish('save')">Save</button>
        <button :disabled="busy" @click="finish('discard')">Discard</button>
        <button :disabled="busy" @click="finish('cancel')">Cancel</button>
      </div>
    </dialog>
  </main>
</template>

<style scoped>
.workspace :deep(button) { padding: 6px 10px; }
.workspace :deep(button:disabled) { cursor: default; opacity: .6; }
.workspace :deep(button[aria-pressed=true]), .workspace :deep(a) { color: var(--accent); }
.workspace :deep(dialog) { background: var(--panel); color: inherit; margin: auto; padding: 24px; width: min(94vw, 560px); max-height: 90dvh; border-radius: 12px; }
.workspace :deep(dialog::backdrop) { background: #000a; }
.workspace :deep(h2), .workspace :deep(legend) { font-weight: 600; padding-block: 14px 6px; }
.workspace :deep(label) { display: block; margin-block: 6px; }
.workspace :deep(input:not([type=range])), .workspace :deep(select), .workspace :deep(textarea) { width: 100%; background: var(--canvas); padding: 8px; border-radius: 6px; }
.workspace :deep([role=alert]) { color: #ffbaaa; overflow-wrap: anywhere; }
.workspace .word { border: none; padding: 4px; }
@media (max-width: 1199px) { aside { z-index: 2; } }
</style>
