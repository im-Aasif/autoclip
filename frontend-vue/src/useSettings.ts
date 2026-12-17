import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { api, type Settings, type SettingsPatch, type ProviderStatus, type SystemStatus } from '../../frontend/src/api'

// A new route must not read defaults from before an outstanding write.
let tail = Promise.resolve()
function ordered<T>(run: () => Promise<T>) {
  const result = tail.then(run)
  tail = result.then(() => {}, () => {})
  return result
}
export const campaignEnabled = ref(false)
function updateFlag(settings: Settings) {
  campaignEnabled.value = !!settings.campaign_features_enabled
  return settings
}
export const readSettings = () => ordered(api.getSettings).then(updateFlag)

function merge(base: Settings, patch: SettingsPatch): Settings {
  const providers = { ...base.providers }
  for (const [name, fields] of Object.entries(patch.providers ?? {})) {
    providers[name] = { ...providers[name], ...fields }
  }
  return {
    ...base, ...patch, providers,
    clips: { ...base.clips, ...patch.clips },
    whisper: { ...base.whisper, ...patch.whisper },
    ingest: { ...base.ingest, ...patch.ingest },
    export: { ...base.export, ...patch.export },
  }
}

export function useSettings() {
  const confirmed = shallowRef<Settings>()
  const pending = shallowRef<SettingsPatch[]>([])
  const settings = computed(() => confirmed.value && pending.value.reduce<Settings>(merge, confirmed.value))
  const providers = shallowRef<ProviderStatus[]>([])
  const system = shallowRef<SystemStatus>()
  const error = ref('')
  const status = ref('')
  const secretBusy = ref(false)
  let version = 0
  let mounted = true
  onScopeDispose(() => { mounted = false })

  async function refreshProviders() {
    if (!mounted) return
    const request = ++version
    try {
      const result = await api.providerStatus()
      if (request === version) providers.value = result
    } catch {
      if (request === version) providers.value = []
    }
  }

  async function load() {
    error.value = ''
    try {
      confirmed.value = await readSettings()
      void refreshProviders()
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Settings unavailable.'
    }
  }
  void load()
  void api.system().then(result => { system.value = result }).catch(() => {})

  async function patch(update: SettingsPatch) {
    pending.value = [...pending.value, update]
    error.value = ''
    status.value = 'Saving…'
    try {
      confirmed.value = await ordered(() => api.putSettings(update)).then(updateFlag)
      if (update.providers) void refreshProviders()
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Could not save settings.'
    } finally {
      pending.value = pending.value.filter(item => item !== update)
      if (!pending.value.length) status.value = error.value ? '' : 'Saved'
    }
  }

  async function secret(key: string, value?: string) {
    if (secretBusy.value) return
    secretBusy.value = true
    error.value = ''
    status.value = ''
    try {
      confirmed.value = await ordered(async () => {
        if (value === undefined) await api.deleteSecret(key)
        else await api.putSecret(key, value)
        return api.getSettings()
      })
      void refreshProviders()
    } catch {
      error.value = 'Could not confirm the key change. Reload to check its status.'
    } finally {
      secretBusy.value = false
    }
  }
  return { settings, providers, system, error, status, load, patch, secretBusy, secret }
}
