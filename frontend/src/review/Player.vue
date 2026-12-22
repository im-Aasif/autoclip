<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { api, formatTimecode, type Clip, type CaptionStyle, type Word, type CropPath, type SplitLayout, type AlternatePreview } from '../api'
import { groupWords, interpolate, measureOutputLevel } from './media'

const props = defineProps<{ clip: Clip; src: string; words: Word[]; dirty: boolean; styleInfo?: CaptionStyle; layout?: SplitLayout; preview?: AlternatePreview }>()
const time = defineModel<number>('time', { required: true })
const video = ref<HTMLVideoElement>()
const canvas = ref<HTMLCanvasElement>()
const crop = shallowRef<CropPath>()
const plan = shallowRef<Word[][]>()
const playing = ref(false)
const muted = ref(false)
const volume = ref(1)
const checking = ref(false)
const notice = ref('')
const style = computed(() => props.styleInfo?.preview)
const groups = computed(() => props.preview?.groups ?? plan.value ?? groupWords(props.words, style.value?.maxWords || 5))
const active = computed(() => groups.value.find(g => g.length && time.value >= g[0].start && time.value <= g[g.length - 1].end))
const ratio = computed(() => {
  if (props.layout || props.clip.layout) return 9 / 16
  const [w, h] = (props.clip.ratio || '9:16').split(':').map(Number)
  return w / h
})
const bounds = computed(() => `${props.clip.start_s}:${props.clip.end_s}:${props.clip.ratio}`)
watch(bounds, async (_, __, cleanup) => {
  crop.value = undefined
  let valid = true
  cleanup(() => { valid = false })
  try {
    const path = props.preview?.crop_path ?? await api.getCropPath(props.clip.id)
    if (valid && path.segments?.length) crop.value = path
  } catch { /* Audio and unreframed jobs have no path. */ }
}, { immediate: true })
watch([bounds, () => props.clip.caption_style, () => props.dirty], async (_, __, cleanup) => {
  plan.value = undefined
  if (props.dirty || props.preview) return
  let valid = true
  cleanup(() => { valid = false })
  try {
    const result = await api.getCaptionPlan(props.clip.id)
    if (valid) plan.value = result.groups
  } catch { /* Use local caption grouping. */ }
}, { immediate: true })

// Draw both split regions from the same decoded frame. Fit each region
// inside its panel with black padding, as in pipeline/export.py.
function draw() {
  const v = video.value, surface = canvas.value
  const ctx = surface?.getContext('2d')
  if (!v || !surface || !ctx || !v.videoWidth || v.readyState < 2) return
  const w = surface.width, h = surface.height, sw = v.videoWidth, sh = v.videoHeight
  ctx.fillStyle = '#18181b'
  ctx.fillRect(0, 0, w, h)
  const layout = props.layout ?? props.clip.layout
  if (layout) {
    const split = Math.round(layout.top_fraction * h)
    for (const part of ['facecam', 'gameplay'] as const) {
      const box = layout[part]
      const width = box.width * sw, height = box.height * sh
      if (width <= 0 || height <= 0) continue
      const top = part === 'facecam' ? 0 : split
      const panel = top ? h - split : split
      const scale = Math.min(w / width, panel / height)
      ctx.drawImage(v, box.x * sw, box.y * sh, width, height, (w - width * scale) / 2,
        top + (panel - height * scale) / 2, width * scale, height * scale)
    }
    return
  }
  const elapsed = Math.max(0, v.currentTime - props.clip.start_s)
  const segments = crop.value?.segments
  const segment = segments?.find(s => elapsed >= s.start_s && elapsed < s.end_s) ?? segments?.at(-1)
  if (segment && !segment.fit && crop.value) {
    const { x, y } = interpolate(segment.keyframes, elapsed)
    const sx = sw / crop.value.source_width, sy = sh / crop.value.source_height
    ctx.drawImage(v, x * sx, y * sy, segment.width * sx, segment.height * sy, 0, 0, w, h)
  } else {
    const cover = Math.max(w / sw, h / sh)
    if (segment?.fit) ctx.filter = 'blur(22px)'
    ctx.drawImage(v, (w - sw * cover) / 2, (h - sh * cover) / 2, sw * cover, sh * cover)
    if (segment?.fit) {
      ctx.filter = 'none'
      const fit = Math.min(w / sw, h / sh)
      ctx.drawImage(v, (w - sw * fit) / 2, (h - sh * fit) / 2, sw * fit, sh * fit)
    }
  }
}
let frame = 0
function sync() {
  const v = video.value
  if (!v) return
  if (v.currentTime >= props.clip.end_s) {
    v.pause()
    v.currentTime = props.clip.start_s
  }
  time.value = v.currentTime
  draw()
}
function playback(active: boolean) {
  playing.value = active
  cancelAnimationFrame(frame)
  if (active) tick()
}
function tick() {
  sync()
  if (video.value && !video.value.paused) frame = requestAnimationFrame(tick)
}
function seek(t: number) {
  if (!video.value) return
  const target = Math.max(props.clip.start_s, Math.min(t, props.clip.end_s - .001))
  video.value.currentTime = target
  time.value = target
}
function toggle() {
  const v = video.value
  if (!v) return
  if (v.paused) void v.play().catch(e => { notice.value = e.message })
  else v.pause()
}
async function check() {
  if (!video.value) return
  checking.value = true
  try { notice.value = (await measureOutputLevel(video.value)).detail }
  catch (e) { notice.value = String(e) }
  finally { checking.value = false }
}
function changeVolume(e: Event) {
  volume.value = (e.target as HTMLInputElement).valueAsNumber
  muted.value = false
  try { localStorage.setItem('autoclip.volume', String(volume.value)) } catch { /* storage disabled */ }
}
onMounted(() => {
  try { volume.value = Math.min(1, Math.max(0, Number(localStorage.getItem('autoclip.volume') ?? 1))) } catch { /* storage disabled */ }
  seek(props.clip.start_s)
})
onScopeDispose(() => { cancelAnimationFrame(frame); video.value?.pause() })
watch([() => props.clip.start_s, () => props.clip.end_s], () => seek(props.clip.start_s))
watch([crop, ratio, () => props.layout, () => props.clip.layout], draw, { flush: 'post' })
defineExpose({ seek, toggle, pause: () => video.value?.pause() })
</script>

<template>
  <div class="player">
    <video ref="video" hidden :src="src" preload="auto" playsinline :volume="volume" :muted="muted"
           @error="notice = 'Source playback unavailable. Check the source file and browser codec support.'"
           @loadedmetadata="seek(clip.start_s)" @loadeddata="draw" @seeked="sync" @timeupdate="sync"
           @play="playback(true)" @pause="playback(false)" />
    <div class="viewport">
      <button class="screen" :style="{ width: `min(100%, ${ratio * 100}cqh)`, aspectRatio: String(ratio) }"
              :aria-label="playing ? 'Pause preview' : 'Play preview'" @click="toggle">
        <canvas ref="canvas" :width="Math.round(960 * Math.min(1, ratio))" :height="Math.round(960 / Math.max(1, ratio))" />
        <div v-if="style && active" class="caption" :style="{ bottom: `${style.marginRatio * 100}%`, fontSize: `${style.sizeRatio * 100}cqh`,
          fontFamily: style.font, textTransform: style.allCaps ? 'uppercase' : 'none', background: style.boxed ? '#000c' : undefined,
          textShadow: `0 0 ${style.outlineWidth}px ${style.outline}` }">
          <template v-for="(word, i) in active" :key="i">
            <br v-if="word.break_before" /><template v-else-if="i">{{ ' ' }}</template>
            <span :style="{ color: style.accent && time >= word.start && time <= word.end ? style.accent : style.primary }">{{ word.text.trim() }}</span>
          </template>
        </div>
      </button>
    </div>
    <div class="transport flex gap-3 justify-center items-center flex-wrap">
      <button @click="toggle">{{ playing ? 'Pause' : 'Play' }}</button>
      <small>{{ formatTimecode(time) }}</small>
      <button @click="muted = !muted">{{ muted ? 'Unmute' : 'Mute' }}</button>
      <input type="range" aria-label="Volume" min="0" max="1" step="0.01" :value="muted ? 0 : volume" @input="changeVolume">
      <button :disabled="checking" @click="check">Check audio</button>
    </div>
    <small v-if="notice" role="status">{{ notice }}</small>
  </div>
</template>

<style scoped>
.player { min-height: 0; display: grid; grid-template-rows: minmax(0,1fr) auto; gap: 8px; }
.transport { font-variant-numeric: tabular-nums; }
.transport button { padding: 5px 12px; border-radius: 20px; font-size: 13px; }
.viewport { background: radial-gradient(ellipse,#22292c,transparent 70%); container-type: size; display: grid; place-items: center; grid-template: 100% / 100%; }
.screen { box-shadow: 0 10px 34px #0008; overflow: hidden; border-radius: 6px; container-type: size; position: relative; background: black; padding: 0; border: 0; }
canvas { width: 100%; height: 100%; }
.caption { position: absolute; inset-inline: 5%; font-weight: 600; line-height: 1.15; }
.caption { text-align: center; text-wrap: balance; overflow-wrap: anywhere; }
.caption { word-spacing: 0.1em; }
input { width: 72px; }
</style>
