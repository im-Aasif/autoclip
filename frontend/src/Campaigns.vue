<script setup lang="ts">
import { listFields, objectives, textFields, useCampaigns } from './useCampaigns'
import type { Campaign } from './shared'

const { enabled, loading, campaigns, draft, baseline, dirty, error, saving, blocked,
  preview, previewing, load, choose, category, save, inspect } = useCampaigns()
const numbers = {
  min_duration_s: 'Minimum duration (seconds)', max_duration_s: 'Maximum duration (seconds)',
  preferred_min_duration_s: 'Preferred minimum duration (seconds)',
  preferred_max_duration_s: 'Preferred maximum duration (seconds)',
  max_clips: 'Maximum candidates', minimum_engagement_rate: 'Minimum engagement rate (%)',
}
function numberChanged(key: keyof typeof numbers, field: HTMLInputElement) {
  draft.value[key] = field.value === '' ? null : field.valueAsNumber
}
</script>

<template>
  <main class="mx-auto max-w-5xl px-6 py-6">
    <h1>Campaigns</h1>
    <p v-if="loading" role="status">Loading campaigns…</p>
    <div v-else-if="!enabled && error" role="alert">{{ error }} <button @click="load">Retry</button></div>
    <p v-else-if="!enabled">Campaign awareness is disabled. Enable it in <RouterLink to="/settings"><span>Settings</span></RouterLink>.</p>
    <template v-else>
      <nav class="flex flex-wrap gap-2 my-5" aria-label="Choose campaign">
        <button :disabled="saving" @click="choose()">New campaign</button>
        <button v-for="item in campaigns" :key="item.id" :disabled="saving" :aria-pressed="draft.id === item.id"
                @click="choose(item)">{{ item.name }}{{ item.status === 'archived' ? ' (archived)' : '' }}</button>
      </nav>
      <form class="panel p-6 rounded-xl" @submit.prevent="save">
        <fieldset :disabled="saving" class="grid gap-4">
          <div class="fields">
            <label>Name<input v-model="draft.name" required></label>
            <label>Category<select :value="draft.category" @change="category(($event.target as HTMLSelectElement).value as Campaign['category'])">
              <option v-for="key in Object.keys(objectives)" :key="key">{{ key }}</option>
            </select></label>
          </div>
          <small>Choosing a category suggests an objective. You can edit it to suit your campaign.</small>
          <label>What kind of clips do you want?<textarea v-model="draft.objective" rows="3" /></label>
          <label>Anything else the AI should look for? (optional)<textarea v-model="draft.instructions" rows="3" /></label>
          <details>
            <summary class="cursor-pointer">More options (optional)</summary>
            <div class="fields mt-4">
              <label v-for="key in textFields" :key="key">{{ key.replaceAll('_', ' ') }}<input v-model="draft[key]"></label>
              <label v-for="key in listFields" :key="key">{{ key.replaceAll('_', ' ') }} (one per line)
                <textarea rows="3" :value="(draft[key] as string[] | undefined)?.join('\n') ?? ''"
                          @input="draft[key] = ($event.target as HTMLTextAreaElement).value.split('\n')" />
              </label>
              <label v-for="platform in ['instagram', 'youtube', 'tiktok']" :key="platform">{{ platform }} tag
                <input v-model="draft.platform_tags[platform]">
              </label>
              <label v-for="(label, key) in numbers" :key="key">{{ label }}
                <input type="number" :value="draft[key]" :min="key === 'minimum_engagement_rate' ? 0 : 1"
                       :max="key === 'max_clips' ? 50 : key === 'minimum_engagement_rate' ? 100 : undefined"
                       :step="key === 'minimum_engagement_rate' ? 'any' : 1" @input="numberChanged(key, $event.target as HTMLInputElement)">
              </label>
              <label>Payoff requirement<select :value="draft.payoff_required ?? null"
                  @change="draft.payoff_required = ($event.target as HTMLSelectElement).value === '' ? null : ($event.target as HTMLSelectElement).value === 'true'">
                <option value="">Unspecified</option><option value="true">Required</option><option value="false">Not specified as required</option>
              </select></label>
              <label>Preferred aspect ratio<select :value="draft.preferred_aspect_ratio ?? ''" @change="draft.preferred_aspect_ratio = ($event.target as HTMLSelectElement).value || null">
                <option value="">Unspecified</option><option>9:16</option><option>1:1</option><option>16:9</option>
              </select></label>
              <label><input v-model="draft.status" type="checkbox" true-value="archived" false-value="active"> Archive campaign</label>
            </div>
          </details>
          <div class="flex gap-3 flex-wrap items-center">
            <button class="primary">{{ saving ? 'Saving…' : 'Save campaign' }}</button>
            <button v-if="draft.id" type="button" @click="choose(baseline, true)">Duplicate</button>
            <button type="button" :disabled="previewing" @click="inspect">Preview detection instructions</button>
            <small v-if="dirty">Unsaved changes</small>
          </div>
          <pre v-if="preview" class="whitespace-pre-wrap">{{ preview }}</pre>
        </fieldset>
        <p v-if="blocked" role="status">Please wait for the campaign save to finish before leaving this page.</p>
        <p v-if="error" role="alert">{{ error }}</p>
      </form>
      <p class="muted mt-4">Requirements are shown for review. Source eligibility, visual content and post-publication results are not verified automatically.</p>
    </template>
  </main>
</template>

<style scoped>
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 310px), 1fr)); gap: 16px; }
input:not([type=checkbox]), select, textarea { display: block; width: 100%; margin-top: 6px; background: var(--canvas); border: 1px solid var(--line); padding: 9px; border-radius: 8px; }
button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); }
</style>
