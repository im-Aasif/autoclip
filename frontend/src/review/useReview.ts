import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { api, type Clip, type Job, type CaptionStyle, type Word, type SplitLayout } from '../api'

export function useReview(jobId: string) {
  const job = shallowRef<Job>()
  const clips = shallowRef<Clip[]>([])
  const styles = shallowRef<CaptionStyle[]>([])
  const selected = ref('')
  const clip = computed(() => clips.value.find(c => c.id === selected.value))
  const loading = ref(false)
  const error = ref('')
  const operation = ref('')
  const busy = computed(() => !!operation.value)
  const words = shallowRef<Word[]>([])
  const savedWords = shallowRef<Word[]>([])
  const layout = shallowRef<SplitLayout>()
  const transcript = ref<'loading' | 'ready' | 'error'>('loading')
  const retry = ref(0)
  const wordsDirty = computed(() => JSON.stringify(words.value) !== JSON.stringify(savedWords.value))
  const dirty = computed(() => wordsDirty.value || !!layout.value)
  const locked = computed(() => busy.value || dirty.value)
  const dialog = ref<HTMLDialogElement>()
  const controller = new AbortController()
  const message = (e: unknown) => e instanceof Error ? e.message : String(e)

  async function load() {
    if (loading.value) return
    loading.value = true
    error.value = ''
    try {
      const [current, list] = await Promise.all([api.getJob(jobId, controller.signal), api.listClips(jobId)])
      job.value = current
      clips.value = list.sort((a, b) => a.rank - b.rank)
      selected.value = clips.value[0]?.id ?? ''
    } catch (e) { error.value = message(e) }
    finally { loading.value = false }
  }
  void load()
  void api.captionStyles().then(list => { styles.value = list }).catch(() => {})

  // Status/style responses must not replace a draft. Only a new time range
  // owns a new transcript, and late responses cannot reach another range.
  const range = computed(() => `${clip.value?.id}:${clip.value?.start_s}:${clip.value?.end_s}`)
  watch([range, retry], async (_, __, cleanup) => {
    const current = clip.value
    if (!current) return
    let valid = true
    cleanup(() => { valid = false })
    words.value = savedWords.value = []
    transcript.value = 'loading'
    try {
      const result = await api.getClipWords(current.id)
      if (!valid) return
      words.value = savedWords.value = result
      transcript.value = 'ready'
    } catch { if (valid) transcript.value = 'error' }
  })

  function addClip(result: Clip) {
    clips.value = [...clips.value.filter(c => c.id !== result.id), result].sort((a, b) => a.rank - b.rank)
    selected.value = result.id
  }
  function update(result: Clip) {
    clips.value = clips.value.map(c => c.id === result.id ? result : c)
  }
  async function mutate(kind: string, request: () => Promise<Clip>) {
    if (busy.value) return false
    operation.value = kind
    error.value = ''
    try {
      update(await request())
      return true
    } catch (e) {
      error.value = message(e)
      return false
    } finally { operation.value = '' }
  }
  function patch(target: Clip, fields: Parameters<typeof api.patchClip>[1]) {
    if (!locked.value) return mutate('clip', () => api.patchClip(target.id, fields))
  }
  function appearance(fields: { ratio?: string; caption_style?: string }) {
    if (!locked.value) return mutate('appearance', () => api.patchCaptions(selected.value, fields))
  }
  function edit(index: number, text: string) {
    if (busy.value) return
    words.value = words.value.map((w, i) => i === index ? { ...w, text } : w)
  }
  async function saveWords() {
    const submitted = words.value
    if (submitted.some(w => !w.text.trim())) {
      error.value = 'Caption words cannot be empty.'
      return false
    }
    if (!await mutate('captions', () => api.patchCaptions(selected.value, { words: submitted }))) return false
    savedWords.value = submitted
    return !wordsDirty.value
  }
  async function saveLayout(value: SplitLayout | null) {
    const submitted = layout.value
    if (!await mutate('layout', () => api.setLayout(selected.value, value))) return false
    if (layout.value !== submitted) return false
    layout.value = undefined
    return true
  }

  let resolve: ((proceed: boolean) => void) | undefined
  function leave() {
    if (busy.value || resolve) return false
    if (!dirty.value) return true
    dialog.value!.showModal()
    return new Promise<boolean>(done => { resolve = done })
  }
  async function finish(choice: 'save' | 'discard' | 'cancel') {
    if (busy.value) return
    if (choice === 'save') {
      if (wordsDirty.value && !await saveWords()) return
      if (layout.value && !await saveLayout(layout.value)) return
    } else if (choice === 'discard') {
      words.value = savedWords.value
      layout.value = undefined
    }
    dialog.value?.close()
    resolve?.(choice !== 'cancel')
    resolve = undefined
  }
  async function select(id: string) {
    if (id !== selected.value && await leave()) {
      error.value = ''
      selected.value = id
    }
  }
  onBeforeRouteLeave(leave)
  onBeforeRouteUpdate(leave)
  function warn(e: BeforeUnloadEvent) {
    if (!locked.value) return
    e.preventDefault()
    e.returnValue = ''
  }
  window.addEventListener('beforeunload', warn)
  onScopeDispose(() => {
    controller.abort()
    resolve?.(false)
    window.removeEventListener('beforeunload', warn)
  })
  return { job, clips, clip, styles, loading, load, operation, error, busy, locked, dirty, layout,
    range, words, savedWords, wordsDirty, transcript, retry, dialog, update, patch, appearance,
    edit, saveWords, saveLayout, select, finish, addClip }
}
