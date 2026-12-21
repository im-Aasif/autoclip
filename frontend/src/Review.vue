<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { api, formatDuration } from './api'
import { useReview } from './review/useReview'
import Player from './review/Player.vue'
import TrimBar from './review/TrimBar.vue'
import LayoutEditor from './review/LayoutEditor.vue'
import Exports from './review/Exports.vue'
import AlternateCuts from './review/AlternateCuts.vue'
import SelectionTools from './review/SelectionTools.vue'
import CustomStyle from './review/CustomStyle.vue'

const props = defineProps<{ jobId: string }>()
const { job, clips, clip, styles, loading, load, operation, error, busy, locked, dirty, layout,
  range, words, savedWords, wordsDirty, transcript, retry, dialog, update, patch, appearance,
  edit, saveWords, saveLayout, select, finish, addClip } = useReview(props.jobId)
const player = ref<InstanceType<typeof Player>>()
const exportsPanel = ref<InstanceType<typeof Exports>>()
const time = ref(0)
const quick = ref(false)
const inspector = ref<HTMLElement>()
const wide = matchMedia('(min-width: 1200px)')
const details = ref(wide.matches)
const resize = () => { details.value = wide.matches }
wide.addEventListener('change', resize)
onScopeDispose(() => wide.removeEventListener('change', resize))
const sections = ['Details', 'Edit', 'Captions'] as const
const section = ref<typeof sections[number]>('Details')
watch(section, () => inspector.value?.scrollTo(0, 0))
watch(quick, () => { section.value = 'Details' })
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
    <SelectionTools v-if="job && !loading" v-model:operation="operation" :job="job" :locked="locked" @created="addClip" />
  </main>
  <main v-else class="workspace">
    <nav aria-label="Ranked clips" class="rail panel overflow-auto">
      <div class="flex items-center justify-between gap-2 mb-4">
        <h1>Highlights</h1>
        <small>{{ clips.length }} clips · {{ kept.length }} kept</small>
      </div>
      <ol>
        <li v-for="(item, i) in clips" :key="item.id" class="relative">
          <button class="cut" :aria-label="`Select clip ${i+1}: ${item.title}`" :aria-pressed="item.id === clip.id" :disabled="busy" @click="select(item.id)">
            <small class="flex justify-between">#{{ String(item.rank).padStart(2, '0') }} <span v-if="item.origin === 'manual'">Manual</span><span v-else-if="item.score != null">{{ item.score }}/100</span></small>
            <strong>{{ item.title }}</strong>
            <small>{{ formatDuration(item.start_s) }} · {{ item.duration_s.toFixed(1) }}s
              <span v-if="item.status !== 'candidate'" class="capitalize ml-1">{{ item.status }}</span>
            </small>
          </button>
          <div class="decisions">
            <button :disabled="locked" :aria-label="`Keep clip ${i+1}: ${item.title}`" @click="patch(item, { status: 'kept' })">✓</button>
            <button :disabled="locked" :aria-label="`Drop clip ${i+1}: ${item.title}`" @click="patch(item, { status: 'discarded' })">×</button>
          </div>
        </li>
      </ol>
      <button class="w-full mt-3" :disabled="locked || !kept.length" @click="render(true)">Export kept</button>
    </nav>
    <section class="stage">
      <div>
        <div class="stage-tools flex items-center gap-2 flex-wrap">
          <small>Source preview</small>
          <SelectionTools v-if="job" v-model:operation="operation" :job="job" :locked="locked" @created="addClip" @open="player?.pause()" />
          <div class="badge mr-auto">{{ layout ? '9:16' : clip.ratio }}</div>
          <button :disabled="locked" @click="quick = !quick">{{ quick ? 'Advanced editing' : 'Quick review' }}</button>
          <button :aria-expanded="details" aria-controls="inspector" @click="details = !details">Inspector</button>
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
    <aside id="inspector" v-show="details" ref="inspector" class="panel overflow-auto">
      <div class="tabs" role="group" aria-label="Inspector sections">
        <button v-for="name in sections" :key="name" :aria-pressed="section === name" :disabled="quick && name !== 'Details'" @click="section = name">
          {{ name }}<i v-if="name === 'Edit' ? layout : name === 'Captions' && wordsDirty" aria-label="Unsaved edits" />
        </button>
        <button class="ml-auto" aria-label="Close inspector" @click="details = false">×</button>
      </div>
      <Exports ref="exportsPanel" v-model:operation="operation" :job-id="jobId" :clips="clips" :locked="locked" @update="update" />
      <div v-show="section === 'Details'" class="summary">
        <p v-if="job?.parent_job_id"><RouterLink :to="`/jobs/${job.parent_job_id}/clips`">Original selection</RouterLink> · Separate regenerated selection</p>
        <div v-if="clip.origin === 'manual'" class="badge">Transcript-selected clip</div>
        <div v-else-if="clip.score != null" class="badge done">Score {{ clip.score }}/100</div>
        <h2>{{ clip.title }}</h2>
        <section v-if="clip.hook"><h3>Opening</h3><p class="quote">{{ clip.hook }}</p></section>
        <section v-if="!quick"><h3>Why this clip</h3><p>{{ clip.reason }}</p></section>
        <AlternateCuts :key="clip.id" v-model:operation="operation" :clip="clip" :words="words" :styles="styles" :src="media" :locked="locked || transcript !== 'ready'"
                       @open="player?.pause()" @update="update" />
        <section v-if="job?.warnings?.length || job?.campaign || clip.visual_review_required">
          <h3>Review checks</h3>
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
        </section>
      </div>
      <template v-if="!quick">
        <div v-show="section === 'Edit'">
          <h2>Aspect ratio</h2>
          <div class="flex gap-2 mb-3">
            <button v-for="ratio in ['9:16','1:1','16:9']" :key="ratio" :aria-pressed="ratio === clip.ratio" :disabled="locked || (!!clip.layout && ratio !== '9:16')" @click="appearance({ ratio })">{{ ratio }}</button>
          </div>
          <LayoutEditor v-if="job?.source?.has_video" :key="clip.id" v-model="layout" :clip="clip" :busy="busy" :src="media" @save="saveLayout" />
        </div>
        <div v-show="section === 'Captions'">
          <h2>Caption style</h2>
          <small>Source captions are approximate. Preview an export to check the final render.</small>
          <select aria-label="Caption style" :value="clip.caption_style" :disabled="locked" @change="appearance({ caption_style: ($event.target as HTMLSelectElement).value })">
            <option v-for="style in styles" :key="style.key" :value="style.key">{{ style.label }}</option>
          </select>
          <CustomStyle v-model:operation="operation" :styles="styles" :current="clip.caption_style" :locked="locked" @open="player?.pause()" @saved="styles = [...styles, $event]" />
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
        </div>
      </template>
    </aside>
    <footer class="flex items-center gap-3 px-6 border-t">
      <strong class="truncate mr-auto">{{ job?.source?.title || clip.title }}</strong>
      <button :disabled="locked" @click="patch(clip, { status: clip.status === 'discarded' ? 'candidate' : 'discarded' })">{{ clip.status === 'discarded' ? 'Restore' : 'Reject' }}<kbd v-if="clip.status !== 'discarded'" aria-hidden="true">R</kbd></button>
      <button :disabled="locked" :aria-pressed="clip.status === 'kept'" @click="patch(clip, { status: 'kept' })">Keep<kbd aria-hidden="true">K</kbd></button>
      <button class="primary" :disabled="locked" @click="render(false)">{{ operation === 'enqueue' ? 'Queuing…' : 'Export this clip' }}</button>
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
.rail { padding: 18px 14px; border-right: 1px solid var(--line); }
.rail h1 { font-size: 17px; letter-spacing: -.35px; }
.rail small { font-size: 12px; }
.cut { text-align: left; width: 100%; padding: 13px; display: grid; gap: 9px; margin-bottom: 7px; border-radius: 10px; border-color: transparent; white-space: normal; }
.cut strong { font-weight: 600; line-height: 1.35; color: var(--ink); }
.cut[aria-pressed=true] { border-color: #70bf9e; background: #20332e; }
.decisions { opacity: 0; position: absolute; bottom: 6px; right: 6px; display: flex; gap: 3px; }
li:hover .decisions,.decisions:focus-within { opacity: 1; }
.decisions button { padding: 3px 8px; background: var(--panel); }
.decisions button:hover { color: var(--accent); }
.stage-tools button { font-size: 12px; padding: 6px 11px; }
aside { padding: 0 20px 20px; border-left: 1px solid var(--line); }
.tabs { position: sticky; top: 0; z-index: 1; background: var(--panel); display: flex; gap: 16px; height: 54px; margin-bottom: 16px; border-bottom: 1px solid var(--line); }
.tabs button { padding: 0 3px; background: none; border: 0; border-radius: 0; border-bottom: 2px solid transparent; color: var(--muted); font-size: 13px; }
.tabs [aria-pressed=true] { border-color: var(--accent); }
.tabs i { display: inline-block; margin-left: 3px; width: 5px; height: 5px; background: var(--accent); border-radius: 50%; }
.summary { margin-top: 20px; }
.summary h2 { font-size: 21px; line-height: 1.3; letter-spacing: -.35px; }
.summary section { padding-top: 18px; margin-top: 20px; border-top: 1px solid var(--line); }
.summary h3 { font-weight: 600; margin-bottom: 6px; }
.summary p { line-height: 1.6; color: #c6ccd1; }
.quote { border-left: 2px solid var(--accent); padding-left: 12px; font-size: 16px; }
footer { background: var(--panel); }
kbd { color: var(--muted); font-size: 12px; margin-left: 8px; }
@media (max-width: 620px) {
  footer { padding-inline: 8px; gap: 6px; justify-content: center; }
  footer strong, kbd { display: none; }
  footer button { padding: 7px 10px; }
}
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
