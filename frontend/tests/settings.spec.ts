import { expect, test } from '@playwright/test'

const system = {
  ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false,
}

function initialSettings() {
  return {
    active_provider: 'openai', providers: { openai: { model: 'old', base_url: null } },
    whisper: { model: 'base', compute_type: 'int8', language: '', diarization: false },
    clips: { min_duration_s: 15, max_duration_s: 90, max_clips: 5 },
    ingest: { ytdlp_format: 'best', cookies_from_browser: '', prefer_youtube_captions: true },
    export: { ratio: '9:16', caption_style: 'default', loudness_lufs: -14,
      prefer_hardware_encoder: false, crf: 20, output_fps: 30,
      video_bitrate_mbps: 5, video_max_bitrate_mbps: 8, write_srt: false },
    insecure_secret_storage: false, keys_present: {},
  }
}

test('rapid settings edits persist both leaves while the first save is delayed', async ({ page }) => {
  const settings = initialSettings()
  const payloads: any[] = []
  let release!: () => void
  const delayed = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/settings' && route.request().method() === 'PUT') {
      const patch = route.request().postDataJSON()
      payloads.push(patch)
      if (payloads.length === 1) await delayed
      if (patch.clips) Object.assign(settings.clips, patch.clips)
      await route.fulfill({ json: settings })
    } else if (path === '/api/settings') await route.fulfill({ json: settings })
    else if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/providers/status') await route.fulfill({ json: [] })
    else await route.fulfill({ status: 404, json: { detail: 'Unexpected request' } })
  })
  await page.goto('/settings')
  const min = page.getByLabel('Min length (s)')
  const max = page.getByLabel('Max length (s)')
  await min.fill('20')
  await min.press('Enter')
  await expect.poll(() => payloads.length).toBe(1)
  await max.fill('80')
  await max.press('Enter')
  release()
  await expect.poll(() => payloads.length).toBe(2)
  await expect.poll(() => settings.clips).toEqual({ min_duration_s: 20, max_duration_s: 80, max_clips: 5 })
  expect(payloads).toEqual([{ clips: { min_duration_s: 20 } }, { clips: { max_duration_s: 80 } }])
  await expect(min).toHaveValue('20')
  await expect(max).toHaveValue('80')
  await page.reload()
  await expect(min).toHaveValue('20')
  await expect(max).toHaveValue('80')
})

test('settings writes survive navigation and a fresh mount waits for them', async ({ page }) => {
  const settings = initialSettings()
  const payloads: any[] = []
  let gets = 0
  let release!: () => void
  const delayed = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/settings' && route.request().method() === 'PUT') {
      const patch = route.request().postDataJSON()
      payloads.push(patch)
      if (payloads.length === 1) await delayed
      if (patch.clips) Object.assign(settings.clips, patch.clips)
      await route.fulfill({ json: settings })
    } else if (path === '/api/settings') {
      gets++
      await route.fulfill({ json: settings })
    } else if (path === '/api/system') await route.fulfill({ json: system })
    else if (['/api/providers/status', '/api/jobs', '/api/sources', '/api/campaigns'].includes(path)) {
      await route.fulfill({ json: [] })
    } else await route.fulfill({ status: 404, json: { detail: 'Unexpected request' } })
  })

  await page.goto('/settings')
  const min = page.getByLabel('Min length (s)')
  const max = page.getByLabel('Max length (s)')
  await min.fill('20')
  await min.press('Enter')
  await expect.poll(() => payloads.length).toBe(1)
  await max.fill('80')
  await max.press('Enter')
  await page.getByRole('link', { name: 'New', exact: true }).click()
  await expect(page).toHaveURL('/')
  const initialGets = gets
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL('/settings')
  // The new mount must not fetch a stale snapshot while writes remain queued.
  await expect(page.getByText('Loading…')).toBeVisible()
  expect(gets).toBe(initialGets)
  release()

  await expect(min).toHaveValue('20')
  await expect(max).toHaveValue('80')
  expect(payloads.slice(0, 2)).toEqual([
    { clips: { min_duration_s: 20 } }, { clips: { max_duration_s: 80 } },
  ])
  expect(gets).toBeGreaterThan(initialGets)
  await page.getByLabel('Max clips').fill('7')
  await page.getByLabel('Max clips').press('Enter')
  await expect.poll(() => settings.clips).toEqual({ min_duration_s: 20, max_duration_s: 80, max_clips: 7 })
  expect(payloads[2]).toEqual({ clips: { max_clips: 7 } })
  await page.reload()
  await expect(min).toHaveValue('20')
  await expect(max).toHaveValue('80')
  await expect(page.getByLabel('Max clips')).toHaveValue('7')
})

test('a rejected edit rolls back only that field', async ({ page }) => {
  const settings = initialSettings()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/**', async route => {
    const req = route.request()
    if (!req.url().endsWith('/settings')) return route.fulfill({ json: [] })
    if (req.method() === 'PUT') {
      const { clips } = req.postDataJSON()
      if (clips.min_duration_s) {
        await gate
        return route.fulfill({ status: 400, json: { detail: 'Invalid minimum' } })
      }
      Object.assign(settings.clips, clips)
    }
    await route.fulfill({ json: settings })
  })
  await page.goto('/settings')
  const min = page.getByLabel('Min length (s)')
  const max = page.getByLabel('Max length (s)')
  await min.fill('99')
  await min.press('Enter')
  await max.fill('70')
  await max.press('Enter')
  release()
  await expect(page.getByRole('alert')).toContainText('Invalid minimum')
  await expect.poll(() => settings.clips.max_duration_s).toBe(70)
  await expect(min).toHaveValue('15')
  await expect(max).toHaveValue('70')
})

test('key changes use only secret endpoints and clear the password input', async ({ page }) => {
  const settings = initialSettings()
  const writes: string[] = []
  await page.route('**/api/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() !== 'GET') {
      writes.push(req.method() + ' ' + path)
      settings.keys_present = { openai: req.method() === 'PUT' }
      return route.fulfill({ status: 204 })
    }
    await route.fulfill({ json: path === '/api/settings' ? settings : path === '/api/system' ? system : [] })
  })
  await page.goto('/settings')
  const key = page.getByLabel('OpenAI-compatible API key', { exact: true })
  await key.fill('mock-value')
  await page.getByRole('button', { name: 'Save OpenAI-compatible API key' }).click()
  await expect(key).toHaveValue('')
  await page.getByRole('button', { name: 'Remove OpenAI-compatible API key' }).click()
  await expect(key).toHaveAttribute('placeholder', 'Not set')
  expect(writes).toEqual(['PUT /api/settings/secrets', 'DELETE /api/settings/secrets/openai'])
})
