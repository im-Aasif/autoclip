<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { api, formatTimecode, type Clip, type Word, type CaptionStyle, type AlternateCut, type AlternatePreview } from '../api'
import Player from './Player.vue'

const props = defineProps<{ clip: Clip; words: Word[]; styles: CaptionStyle[]; locked: boolean; src: string }>()
const operation = defineModel<string>('operation', { required: true })
const emit = defineEmits<{ update: [clip: Clip]; open: [] }>()
const dialog = ref<HTMLDialogElement>()
const cuts = shallowRef<AlternateCut[]>([])
const revision = ref<string | null>(null)
const chosen = ref('')
const preview = shallowRef<AlternatePreview>()
const view = ref<'current' | 'alternate'>('alternate')
const error = ref('')
const time = ref(0)
let alive = true
onScopeDispose(() => { alive = false })
const showing = computed(() => view.value === 'alternate' ? preview.value?.clip : props.clip)
const payload = () => ({ selection_revision: revision.value!, cut_id: chosen.value,
  expected_start_s: props.clip.start_s, expected_end_s: props.clip.end_s })
async function open() {
  if (props.locked) return
  emit('open')
  dialog.value?.showModal()
  await load()
}
async function load() {
  operation.value = 'alternatives'
  error.value = ''
  preview.value = undefined
  try {
    const result = await api.getAlternatives(props.clip.id)
    if (!alive) return
    cuts.value = result.cuts
    revision.value = result.selection_revision
    chosen.value = ''
  } catch (e) { if (alive) error.value = String(e) }
  finally { if (alive) operation.value = '' }
}
async function inspect(id: string) {
  chosen.value = id
  preview.value = undefined
  view.value = 'alternate'
  error.value = ''
  operation.value = 'preview'
  try {
    const result = await api.previewAlternative(props.clip.id, payload())
    if (alive) preview.value = result
  } catch (e) { if (alive) error.value = String(e) }
  finally { if (alive) operation.value = '' }
}
async function apply() {
  if (!preview.value || operation.value) return
  operation.value = 'alternate'
  error.value = ''
  try {
    const result = await api.applyAlternative(props.clip.id, payload())
    if (!alive) return
    emit('update', result)
    preview.value = undefined
    dialog.value?.close()
  } catch (e) { if (alive) error.value = String(e) }
  finally { if (alive) operation.value = '' }
}
function close() {
  if (operation.value) return
  preview.value = undefined
  dialog.value?.close()
}
</script>

<template>
  <section>
    <h3>Alternate cuts</h3>
    <p>Compare boundaries before applying. Save or discard drafts first.</p>
    <button :disabled="locked" @click="open">Compare cuts</button>
    <dialog ref="dialog" aria-label="Compare alternate cuts" @cancel.prevent="close">
      <h2>Compare alternate cuts</h2>
      <p>Applying changes only the trim. Caption edits within the new range, style, layout and previous exports are retained. Words outside the new range are removed; newly included words use the source transcript.</p>
      <p v-if="error" role="alert">{{ error }} <button :disabled="!!operation" @click="load">Reload alternatives</button></p>
      <p v-if="operation" role="status">{{ operation === 'preview' ? 'Preparing preview…' : 'Working…' }}</p>
      <p v-else-if="!cuts.length && !error">No alternate cuts saved for this selection. Existing jobs are not regenerated.</p>
      <p>Current: {{ formatTimecode(clip.start_s) }}–{{ formatTimecode(clip.end_s) }} · {{ clip.duration_s.toFixed(1) }}s</p>
      <div class="flex gap-2 flex-wrap my-3" role="group" aria-label="Available cuts">
        <button v-for="(cut, index) in cuts" :key="cut.id" :aria-pressed="chosen === cut.id" :disabled="!!operation"
                @click="inspect(cut.id)">
          {{ index === 0 ? 'Original' : `Alternate ${index}` }}: {{ formatTimecode(cut.start_s) }}–{{ formatTimecode(cut.end_s) }} · {{ (cut.end_s - cut.start_s).toFixed(1) }}s
        </button>
      </div>
      <template v-if="preview">
        <p>Compared with current: {{ (preview.clip.duration_s - clip.duration_s).toFixed(1) }}s duration change.</p>
        <div class="flex gap-2 my-3" role="group" aria-label="Comparison preview">
          <button :aria-pressed="view === 'current'" @click="view = 'current'">Play current</button>
          <button :aria-pressed="view === 'alternate'" @click="view = 'alternate'">Play alternate</button>
        </div>
        <Player v-if="showing" :key="`${chosen}:${view}`" v-model:time="time" :clip="showing" :src="src"
                :words="view === 'alternate' ? preview.words : words" :dirty="false"
                :preview="view === 'alternate' ? preview : undefined" :style-info="styles.find(s => s.key === clip.caption_style)" />
        <p class="my-3">{{ (view === 'alternate' ? preview.words : words).map(w => w.text).join(' ') }}</p>
        <small>Source preview uses export crop and caption grouping. Check the rendered export for final typography.</small>
      </template>
      <div class="flex gap-2 mt-4">
        <button class="primary" :disabled="!!operation || !preview || (preview.clip.start_s === clip.start_s && preview.clip.end_s === clip.end_s)" @click="apply">Apply alternate cut</button>
        <button :disabled="!!operation" @click="close">Close comparison</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
dialog { width: min(94vw, 760px) !important; overflow: auto; }
dialog :deep(.player) { max-height: 48dvh; }
</style>
