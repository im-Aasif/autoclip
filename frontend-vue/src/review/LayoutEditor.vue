<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Clip, SplitLayout } from '../../../frontend/src/api'

const props = defineProps<{ clip: Clip; src: string; busy: boolean }>()
const draft = defineModel<SplitLayout>()
const emit = defineEmits<{ save: [value: SplitLayout | null] }>()
const initial: SplitLayout = { mode: 'split', facecam: { x: 0, y: 0, width: .3, height: .3 },
  gameplay: { x: 0, y: 0, width: 1, height: 1 }, top_fraction: .4 }
const value = computed(() => draft.value ?? props.clip.layout ?? initial)
const regions = ['facecam', 'gameplay'] as const
const fields = ['x', 'y', 'width', 'height'] as const
const region = ref<typeof regions[number]>('facecam')
const source = ref<HTMLVideoElement>()
const time = ref(props.clip.start_s)
watch(() => props.clip.start_s, t => { time.value = t })
watch(time, t => { if (source.value) source.value.currentTime = t })
function percent(key: typeof fields[number], input: HTMLInputElement) {
  const name = region.value
  draft.value = { ...value.value, [name]: { ...value.value[name], [key]: Number(input.value) / 100 } }
}
function point(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) }
}
let origin: ReturnType<typeof point> | undefined
function begin(e: PointerEvent) {
  if (props.busy) return
  origin = point(e)
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function draw(e: PointerEvent) {
  if (!origin || props.busy) return
  const { x, y } = point(e)
  const width = Math.abs(x - origin.x), height = Math.abs(y - origin.y)
  if (width < .01 || height < .01) return
  draft.value = { ...value.value, [region.value]: { x: Math.min(x, origin.x), y: Math.min(y, origin.y), width, height } }
}
</script>

<template>
  <fieldset :disabled="busy" class="grid gap-3">
    <legend>Split layout</legend>
    <div><button v-for="name in regions" :key="name" :aria-pressed="name === region" @click="region = name">{{ name }}</button></div>
    <small>Draw a source rectangle or adjust its percentages.</small>
    <div class="relative touch-none" @pointerdown="begin" @pointermove="draw" @pointerup="draw($event); origin = undefined" @pointercancel="origin = undefined">
      <video ref="source" :src="src" muted playsinline preload="metadata" class="pointer-events-none" style="height:auto"
             @loadedmetadata="($event.target as HTMLVideoElement).currentTime = time" />
      <div v-for="name in regions" :key="name" class="absolute pointer-events-none border-2"
           :style="{ left: value[name].x*100+'%', top: value[name].y*100+'%', width: value[name].width*100+'%', height: value[name].height*100+'%', borderColor: name === 'facecam' ? 'gold' : 'cyan' }" />
    </div>
    <label>Source frame<input v-model.number="time" type="range" :min="clip.start_s" :max="clip.end_s" step="0.1"></label>
    <div class="grid grid-cols-2 gap-2">
      <label v-for="key in fields" :key="key">{{ region }} {{ key }} (%)
        <input type="number" :value="Number((value[region][key]*100).toFixed(1))" step="0.1" :min="key === 'x' || key === 'y' ? 0 : 1" max="100"
               @input="percent(key, $event.target as HTMLInputElement)">
      </label>
    </div>
    <label>Facecam height: {{ Math.round(value.top_fraction*100) }}%
      <input type="range" min="20" max="60" :value="value.top_fraction*100" @input="draft = { ...value, top_fraction: ($event.target as HTMLInputElement).valueAsNumber / 100 }">
    </label>
    <button @click="emit('save', value)">Save split layout</button>
    <button v-if="draft" @click="draft = undefined">Discard layout changes</button>
    <button v-else-if="clip.layout" @click="emit('save', null)">Use standard layout</button>
  </fieldset>
</template>
