<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { api, type CaptionStyle, type CustomStyleRequest } from '../api'

const props = defineProps<{ styles: CaptionStyle[]; current: string; locked: boolean }>()
const operation = defineModel<string>('operation', { required: true })
const emit = defineEmits<{ saved: [style: CaptionStyle]; open: [] }>()
const dialog = ref<HTMLDialogElement>()
const draft = ref<CustomStyleRequest>()
const error = ref('')
const discard = ref(false)
const active = ref(false)
const busy = computed(() => !!operation.value)
let initial = ''
let alive = true
const dirty = computed(() => active.value && JSON.stringify(draft.value) !== initial)
function reset(baseKey: string) {
  const base = props.styles.find(s => s.key === baseKey)
  if (!base) return
  const p = base.preview
  draft.value = { label: '', base_style: base.key, font: p.font, size_ratio: p.sizeRatio,
    primary: p.primary, accent: p.accent, outline: p.outline, outline_width: p.outlineWidth,
    margin_v_ratio: p.marginRatio, max_words: p.maxWords, all_caps: p.allCaps }
}
function open() {
  if (props.locked) return
  reset(props.current)
  if (!draft.value) return
  initial = JSON.stringify(draft.value)
  error.value = ''
  discard.value = false
  active.value = true
  emit('open')
  dialog.value?.showModal()
}
function close(force = false) {
  if (busy.value) return
  if (dirty.value && !force) { discard.value = true; return }
  active.value = false
  discard.value = false
  dialog.value?.close()
}
async function save() {
  if (!draft.value || busy.value) return
  operation.value = 'custom-style'
  error.value = ''
  try {
    const result = await api.createCaptionStyle(draft.value)
    if (!alive) return
    emit('saved', result)
    active.value = false
    dialog.value?.close()
  } catch (e) { if (alive) error.value = e instanceof Error ? e.message : String(e) }
  finally { if (alive) operation.value = '' }
}
function warn(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault(); event.returnValue = ''
}
window.addEventListener('beforeunload', warn)
function guard() {
  if (!dirty.value) return true
  error.value = 'Save or discard this style draft before leaving.'
  return false
}
onBeforeRouteLeave(guard)
onBeforeRouteUpdate(guard)
onScopeDispose(() => { alive = false; window.removeEventListener('beforeunload', warn) })
</script>

<template>
  <button :disabled="locked" @click="open">Create reusable caption style</button>
  <dialog ref="dialog" aria-label="Reusable caption style" @cancel.prevent="close()">
    <h2>Reusable caption style</h2>
    <p>Save a new immutable style for any project. Existing styles, reviewed clips and queued exports will not change. Select the saved style to apply it.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="draft">
      <label>Style name<input v-model="draft.label" maxlength="80" :disabled="busy"></label>
      <p>Based on {{ styles.find(s => s.key === draft?.base_style)?.label }}</p>
      <label>Font<select v-model="draft.font" :disabled="busy"><option>Anton</option><option>Inter</option></select></label>
      <label>Size (% of frame height)<input :value="Number((draft.size_ratio * 100).toFixed(1))" type="number" min="2" max="10" step="0.1" :disabled="busy" @input="draft.size_ratio = Number(($event.target as HTMLInputElement).value) / 100"></label>
      <label>Text colour<input v-model="draft.primary" type="color" :disabled="busy"></label>
      <label><input type="checkbox" :checked="draft.accent !== null" :disabled="busy" @change="draft.accent = ($event.target as HTMLInputElement).checked ? '#FFE500' : null"> Highlight active word</label>
      <label v-if="draft.accent !== null">Highlight colour<input v-model="draft.accent" type="color" :disabled="busy"></label>
      <label>Outline colour<input v-model="draft.outline" type="color" :disabled="busy"></label>
      <label>Outline width<input v-model.number="draft.outline_width" type="number" min="0" max="8" step="0.5" :disabled="busy"></label>
      <label>Bottom margin (% of frame height)<input :value="Number((draft.margin_v_ratio * 100).toFixed(1))" type="number" min="4" max="40" step="0.5" :disabled="busy" @input="draft.margin_v_ratio = Number(($event.target as HTMLInputElement).value) / 100"></label>
      <label>Maximum words per group<input v-model.number="draft.max_words" type="number" min="1" max="12" :disabled="busy"></label>
      <label><input v-model="draft.all_caps" type="checkbox" :disabled="busy"> All caps</label>
      <p class="sample" :style="{ fontFamily: draft.font, color: draft.primary, fontSize: `${draft.size_ratio * 500}px`, textTransform: draft.all_caps ? 'uppercase' : 'none', WebkitTextStroke: `${draft.outline_width / 4}px ${draft.outline}` }">Your caption style</p>
      <small>Static text sample only. Use Review and the rendered export to check timing, wrapping and final typography.</small>
      <div class="flex gap-2 my-3">
        <button class="primary" :disabled="busy || !draft.label.trim()" @click="save">Save reusable style</button>
        <button :disabled="busy" @click="close()">Close style editor</button>
      </div>
      <div v-if="discard" role="group" aria-label="Unsaved style draft">
        <p>Discard this unsaved style draft?</p>
        <button :disabled="busy" @click="close(true)">Discard style draft</button>
        <button @click="discard = false">Continue editing style</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.sample { padding: 18px; margin-block: 12px; background: var(--canvas); text-align: center; }
</style>
