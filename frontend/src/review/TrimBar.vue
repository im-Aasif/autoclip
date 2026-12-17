<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatTimecode, type Clip, type Word } from '../api'

const props = defineProps<{ clip: Clip; duration?: number; words: Word[]; disabled: boolean; time: number }>()
const emit = defineEmits<{ commit: [bounds: { start_s: number; end_s: number }]; seek: [time: number] }>()
type Edge = 'start_s' | 'end_s'
const edges: Edge[] = ['start_s', 'end_s']
const track = ref<HTMLElement>()
const drag = ref<{ edge: Edge; value: number; pointer: number }>()
const original = props.clip
const low = computed(() => Math.max(0, Math.min(original.start_s - 5, props.clip.start_s)))
const high = computed(() => Math.min(props.duration || Infinity, Math.max(original.end_s + 5, props.clip.end_s)))
const min = (edge: Edge) => edge === 'start_s' ? low.value : props.clip.start_s + 1
const max = (edge: Edge) => edge === 'end_s' ? high.value : props.clip.end_s - 1
const position = (t: number) => 100 * (t - low.value) / (high.value - low.value) + '%'
const value = (edge: Edge) => drag.value?.edge === edge ? drag.value.value : props.clip[edge]
const clamp = (edge: Edge, t: number) => Math.min(max(edge), Math.max(min(edge), Math.round(t * 1000) / 1000))
function time(e: MouseEvent) {
  const box = track.value!.getBoundingClientRect()
  return low.value + (e.clientX - box.left) / box.width * (high.value - low.value)
}
function commit(edge: Edge, t: number) {
  const { start_s, end_s } = props.clip
  const next = clamp(edge, t)
  if (!props.disabled && next !== props.clip[edge]) emit('commit', { start_s, end_s, [edge]: next })
}
function key(e: KeyboardEvent, edge: Edge) {
  const now = props.clip[edge]
  const values: Record<string, number> = { ArrowLeft: now - .1, ArrowDown: now - .1, ArrowUp: now + .1,
    ArrowRight: now + .1, PageUp: now + 1, PageDown: now - 1, Home: min(edge), End: max(edge) }
  if (!Object.hasOwn(values, e.key)) return
  e.preventDefault()
  if (!drag.value) commit(edge, values[e.key])
}
function begin(e: PointerEvent, edge: Edge) {
  if (props.disabled || drag.value || e.button !== 0) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag.value = { edge, pointer: e.pointerId, value: props.clip[edge] }
}
function move(e: PointerEvent) {
  const state = drag.value
  if (!state || e.pointerId !== state.pointer) return
  let distance = .5
  const raw = time(e)
  let next = raw
  for (const word of props.words) {
    const t = state.edge === 'start_s' ? word.start : word.end
    if (Math.abs(t - raw) < distance) {
      next = t
      distance = Math.abs(t - raw)
    }
  }
  state.value = clamp(state.edge, next)
}
function finish(e: PointerEvent) {
  if (!drag.value || e.pointerId !== drag.value.pointer) return
  commit(drag.value.edge, drag.value.value)
  drag.value = undefined
}
</script>

<template>
  <div class="px-3">
    <div ref="track" class="track" @pointerdown.self="emit('seek', time($event))">
      <div class="interval" :style="{ left: position(value('start_s')), right: `calc(100% - ${position(value('end_s'))})` }" />
      <div class="speech" aria-hidden="true">
        <i v-for="(word, i) in words" :key="i" :style="{ left: position(word.start), width: (word.end-word.start)*100/(high-low)+'%' }" />
      </div>
      <i class="cursor" :style="{ left: position(props.time) }" />
      <div v-for="edge in edges" :key="edge" role="slider" tabindex="0" class="handle"
           :aria-label="edge === 'start_s' ? 'Start of clip' : 'End of clip'" :aria-disabled="disabled"
           :aria-valuemin="min(edge)" :aria-valuemax="max(edge)" :aria-valuenow="value(edge)"
           :aria-valuetext="formatTimecode(value(edge))" :style="{ left: position(value(edge)) }"
           @keydown="key($event, edge)" @pointerdown="begin($event, edge)" @pointermove="move"
           @pointerup="finish" @pointercancel="drag = undefined" />
    </div>
    <small>{{ formatTimecode(value('start_s')) }} → {{ formatTimecode(value('end_s')) }}</small>
  </div>
</template>

<style scoped>
.track { position: relative; height: 52px; border-radius: 6px; margin: 6px 0; background: #24292c; cursor: crosshair; }
.interval, i { position: absolute; inset-block: 0; background: #275246; pointer-events: none; }
.speech { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.interval { border-block: 1px solid var(--accent); background: #91e7bf10; }
i { min-width: 1px; background: repeating-linear-gradient(to right,#75b9a2 0 2px,transparent 2px 4px); inset-block: 10px; border-right: 2px solid #24292c; }
.cursor { width: 2px; background: white; inset-block: 0; }
.handle { position: absolute; inset-block: -3px; width: 10px; transform: translateX(-50%); background: var(--accent); border-radius: 4px; cursor: ew-resize; touch-action: none; }
</style>
