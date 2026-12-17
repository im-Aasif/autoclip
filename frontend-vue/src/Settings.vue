<script setup lang="ts">
import { computed } from 'vue'
import { reference } from './shared'
import { useSettings } from './useSettings'
import SettingField from './SettingField.vue'

const { settings, providers, system, error, status, load, patch, secretBusy, secret } = useSettings()
const active = computed(() => settings.value?.active_provider ?? '')
const provider = computed(() => settings.value?.providers[active.value])
const models = computed(() => providers.value.find(p => p.name === active.value)?.models ?? [])
const keys = {
  anthropic: 'Anthropic API key', openai: 'OpenAI-compatible API key',
  gemini: 'Google Gemini API key', huggingface_token: 'HuggingFace token',
}
const clipFields = { min_duration_s: 'Min length (s)', max_duration_s: 'Max length (s)', max_clips: 'Max clips' }
const exportFields = {
  loudness_lufs: 'Loudness target (LUFS)', output_fps: 'Output frame rate',
  video_bitrate_mbps: 'Video target (Mbps)', video_max_bitrate_mbps: 'Video ceiling (Mbps)',
}
function saveKey(key: string, form: HTMLFormElement) {
  const input = form.elements.namedItem('credential') as HTMLInputElement
  const value = input.value.trim()
  input.value = ''
  if (value) void secret(key, value)
}
</script>

<template>
  <main class="mx-auto max-w-5xl px-6 pb-12">
    <div class="sticky top-0 py-4 z-10" style="background:var(--canvas)">
      <div class="flex items-center justify-between">
        <h1>Settings</h1><span role="status">{{ status }}</span>
      </div>
      <div v-if="error" role="alert" class="mt-2">
        {{ error }} <button v-if="!settings" @click="load">Retry</button>
      </div>
    </div>
    <p v-if="!settings && !error">Loading…</p>
    <template v-if="settings">
      <p class="muted mb-4">Changes save automatically for future projects. Press Enter or leave a field to save.</p>
      <section>
        <h2>AI provider</h2>
        <div class="flex flex-wrap gap-2">
          <button v-for="name in Object.keys(settings.providers)" :key="name" :aria-pressed="name === active"
                  @click="patch({ active_provider: name })">{{ name }}</button>
        </div>
        <small v-for="p in providers.filter(p => p.name === active)" :key="p.name">
          {{ p.available ? 'Reachable' : p.detail || 'Unavailable' }}
        </small>
        <div :key="active" class="fields">
          <SettingField label="Model" :value="provider?.model ?? ''" list="models"
                        @commit="patch({ providers: { [active]: { model: $event } } })" />
          <datalist id="models"><option v-for="name in models" :key="name" :value="name" /></datalist>
          <SettingField label="Base URL" :value="provider?.base_url ?? ''" placeholder="Provider default"
                        @commit="patch({ providers: { [active]: { base_url: $event || null } } })" />
        </div>
      </section>
      <section>
        <h2>Keys</h2>
        <p v-if="settings.insecure_secret_storage" role="alert">No OS keyring available. Keys are stored in plain text on this computer.</p>
        <p v-else class="muted">Stored in your OS keyring.</p>
        <form v-for="(label, key) in keys" :key="key" class="flex flex-wrap gap-2 items-end"
              @submit.prevent="saveKey(key, $event.target as HTMLFormElement)">
          <label class="grow">{{ label }}
            <input name="credential" type="password" autocomplete="new-password" required :disabled="secretBusy"
                   :placeholder="settings.keys_present[key] ? 'Saved — enter replacement' : 'Not set'">
          </label>
          <button :disabled="secretBusy" :aria-label="'Save ' + label">Save</button>
          <button v-if="settings.keys_present[key]" type="button" :disabled="secretBusy" :aria-label="'Remove ' + label"
                  @click="secret(key)">Remove</button>
        </form>
      </section>
      <section>
        <h2>Transcription</h2>
        <div class="fields">
          <label>Whisper model
            <select :value="settings.whisper.model" @change="patch({ whisper: { model: ($event.target as HTMLSelectElement).value } })">
              <option v-for="model in ['tiny','base','small','medium','large-v3']" :key="model">{{ model }}</option>
            </select>
          </label>
          <SettingField label="Language" :value="settings.whisper.language" placeholder="Auto-detect" @commit="patch({ whisper: { language: $event } })" />
        </div>
        <label><input type="checkbox" :checked="settings.whisper.diarization" :disabled="!system?.diarization_available"
                      @change="patch({ whisper: { diarization: ($event.target as HTMLInputElement).checked } })"> Identify speakers</label>
        <small v-if="!system?.diarization_available">Requires local diarization support.</small>
      </section>
      <section>
        <h2>Clip defaults</h2>
        <div class="fields">
          <SettingField v-for="(label, key) in clipFields" :key="key" :label="label" :value="settings.clips[key]"
                        @commit="patch({ clips: { [key]: $event } })" />
        </div>
        <label><input type="checkbox" :checked="settings.campaign_features_enabled"
                      @change="patch({ campaign_features_enabled: ($event.target as HTMLInputElement).checked })"> Enable campaign-aware highlight selection</label>
        <a v-if="settings.campaign_features_enabled" :href="reference('/campaigns')">Manage campaigns ↗</a>
      </section>
      <section>
        <h2>Import</h2>
        <label>YouTube cookies from
          <select :value="settings.ingest.cookies_from_browser" @change="patch({ ingest: { cookies_from_browser: ($event.target as HTMLSelectElement).value } })">
            <option value="">None</option>
            <option v-for="name in ['chrome','firefox','edge','brave','chromium','safari']" :key="name">{{ name }}</option>
          </select>
        </label>
        <small>Sign in and close the selected browser before importing.</small>
      </section>
      <section>
        <h2>Export</h2>
        <div class="fields">
          <label>Default ratio
            <select :value="settings.export.ratio" @change="patch({ export: { ratio: ($event.target as HTMLSelectElement).value } })">
              <option>9:16</option><option>1:1</option><option>16:9</option>
            </select>
          </label>
          <SettingField v-for="(label, key) in exportFields" :key="key" :label="label" :value="settings.export[key]"
                        @commit="patch({ export: { [key]: $event } })" />
        </div>
        <label><input type="checkbox" :checked="settings.export.prefer_hardware_encoder"
                      @change="patch({ export: { prefer_hardware_encoder: ($event.target as HTMLInputElement).checked } })"> Use GPU encoding when available</label>
        <small v-if="system && !system.nvenc_works">GPU encoding unavailable. Exports will use the CPU.</small>
        <label><input type="checkbox" :checked="settings.export.write_srt"
                      @change="patch({ export: { write_srt: ($event.target as HTMLInputElement).checked } })"> Also write an .srt sidecar</label>
      </section>
      <section v-if="system">
        <h2>This machine</h2>
        <p>{{ system.platform }} · Python {{ system.python_version }} · FFmpeg {{ system.ffmpeg_version || 'not found' }}</p>
        <p>{{ system.accel }} · {{ system.gpu_name || 'No GPU detected' }} · Whisper {{ system.compute_type }}</p>
        <p>GPU encoding: {{ system.nvenc_works ? 'available' : 'unavailable' }} · Captions: {{ system.has_libass ? 'available' : 'libass missing' }}</p>
      </section>
    </template>
  </main>
</template>

<style scoped>
section { display: grid; gap: 14px; padding: 22px; background: var(--panel); border-radius: 12px; margin-bottom: 16px; }
h2 { font-size: 17px; font-weight: 600; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 16px; }
:deep(input:not([type=checkbox])), select { display: block; width: 100%; background: var(--canvas); border: 1px solid var(--line); padding: 9px; border-radius: 8px; margin-top: 6px; }
button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); }
[role=alert] { color: #ffbaaa; overflow-wrap: anywhere; }
</style>
