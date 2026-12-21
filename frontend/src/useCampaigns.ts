import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { api, type Campaign } from './shared'
import { readSettings } from './useSettings'

const blank = (): Campaign => ({ name: '', category: 'general', status: 'active', objective: '', instructions: '', requirements: [], restrictions: [], unconfirmed: [], review_checks: [], source_urls: [], platform_tags: {}, min_duration_s: null, max_duration_s: null })

const categoryObjectives: Record<string, string> = {
  general: 'Find self-contained moments with a clear setup and payoff.',
  gaming: 'Find entertaining gameplay moments, discoveries, challenges and reactions.',
  technology: 'Find clear technical insights, experiments and practical explanations.',
  business: 'Find actionable lessons, experiences and useful business insights.',
  education: 'Find clear explanations, discoveries and useful examples.',
  entertainment: 'Find funny reactions, engaging anecdotes and satisfying stories.',
}

export const textFields = ['description', 'creator', 'campaign_url', 'campaign_platform', 'audience', 'tone', 'hook_requirements', 'storytelling_requirements', 'caption_requirements', 'disclosure_requirements', 'audience_geography', 'account_eligibility', 'preferred_caption_style', 'preferred_video_layout', 'face_tracking_preferences', 'gameplay_preservation'] as const
export const listFields = ['source_urls', 'preferred_topics', 'highlight_types', 'excluded_topics', 'content_restrictions', 'requirements', 'restrictions', 'supported_platforms', 'required_hashtags', 'unconfirmed', 'review_checks'] as const
export const objectives = categoryObjectives

export function useCampaigns() {
  const enabled = ref(false)
  const loading = ref(false)
  const campaigns = shallowRef<Campaign[]>([])
  const draft = ref<Campaign>(blank())
  const baseline = shallowRef(blank())
  const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(baseline.value))
  const error = ref('')
  const saving = ref(false)
  const blocked = ref(false)
  const preview = ref('')
  const previewing = ref(false)
  let version = 0

  async function load() {
    loading.value = true
    error.value = ''
    try {
      enabled.value = (await readSettings()).campaign_features_enabled
      if (enabled.value) campaigns.value = await api.listCampaigns()
    } catch (e) {
      enabled.value = false
      error.value = e instanceof Error ? e.message : 'Cannot load campaigns.'
    } finally {
      loading.value = false
    }
  }
  void load()

  function invalidate() {
    version++
    preview.value = ''
    previewing.value = false
  }
  watch(draft, invalidate, { deep: true, flush: 'sync' })

  function canLeave() {
    if (saving.value) {
      blocked.value = true
      return false
    }
    return !dirty.value || window.confirm('Discard unsaved campaign changes?')
  }
  onBeforeRouteLeave(canLeave)
  function warn(event: BeforeUnloadEvent) {
    if (!dirty.value && !saving.value) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', warn)
  onScopeDispose(() => window.removeEventListener('beforeunload', warn))

  function choose(next = blank(), duplicate = false) {
    if (!canLeave()) return
    error.value = ''
    baseline.value = duplicate ? blank() : next
    draft.value = structuredClone(next)
    if (duplicate) {
      delete draft.value.id
      draft.value.name += ' copy'
    }
  }

  function category(value: Campaign['category']) {
    const current = draft.value
    if (!current.objective.trim() || (!current.id && Object.values(objectives).includes(current.objective))) {
      current.objective = objectives[value]
    }
    current.category = value
  }

  async function save() {
    if (saving.value || !enabled.value) return
    saving.value = true
    error.value = ''
    invalidate()
    try {
      const saved = await api.saveCampaign(draft.value)
      baseline.value = saved
      draft.value = structuredClone(saved)
      campaigns.value = [saved, ...campaigns.value.filter(c => c.id !== saved.id)]
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Save failed.'
    } finally {
      saving.value = false
      blocked.value = false
    }
  }

  async function inspect() {
    const request = ++version
    previewing.value = true
    preview.value = ''
    error.value = ''
    try {
      const result = await api.previewCampaign(draft.value)
      if (request === version) preview.value = result.core + '\n\n' + result.selection_guidance
    } catch (e) {
      if (request === version) error.value = e instanceof Error ? e.message : 'Preview failed.'
    } finally {
      if (request === version) previewing.value = false
    }
  }

  return { enabled, loading, campaigns, draft, baseline, dirty, error, saving, blocked, preview, previewing,
    load, choose, category, save, inspect }
}
