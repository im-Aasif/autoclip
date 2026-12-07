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

const clip = {
    id: 'clip-1', job_id: 'job-1', rank: 1, start_s: 10, end_s: 30,
    duration_s: 20, start_word: 0, end_word: 1, title: 'A clip', hook: '',
    score: 90, reason: 'A good moment', status: 'candidate', user_trimmed: false,
    visual_review_required: false, visual_review_status: 'pending', caption_style: 'default',
    ratio: '9:16', layout: null, exports: [],
}
const job = {
    id: 'job-1', source_id: 'source-1', status: 'done', current_stage: 'done',
    progress: 1, error: null, provider: 'openai', warnings: [], created_at: '',
    updated_at: '', started_at: null, finished_at: null, elapsed_s: null, stage_timings: {},
    source: { id: 'source-1', type: 'upload', title: 'Test source', url: null,
      filename: 'test.mp3', channel: null, duration_s: 60, width: null, height: null,
      fps: null, has_audio: true, has_video: false, created_at: '' },
}

test('rejected trim restores saved bounds and commits only once', async ({ page }) => {
  const commits: any[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/clips/clip-1' && route.request().method() === 'PATCH') {
      commits.push(route.request().postDataJSON())
      await route.fulfill({ status: 422, json: { detail: 'Trim rejected by server' } })
    } else if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') await route.fulfill({ json: job })
    else if (path === '/api/jobs/job-1/clips') await route.fulfill({ json: [clip] })
    else if (path === '/api/caption-styles' || path === '/api/clips/clip-1/words') await route.fulfill({ json: [] })
    else if (path === '/api/clips/clip-1/caption-plan') await route.fulfill({ json: { groups: [] } })
    else await route.fulfill({ status: 404, json: { detail: 'Not found' } })
  })
  await page.goto('/jobs/job-1/clips')
  await expect(page.getByText('00:10.00 → 00:30.00')).toBeVisible()
  const handle = page.getByRole('button', { name: 'Drag start of clip' })
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2 + 40, box!.y + box!.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByText('Trim rejected by server')).toBeVisible()
  await expect(page.getByText('00:10.00 → 00:30.00')).toBeVisible()
  expect(commits).toHaveLength(1)
  expect(commits[0].start_s).toBeGreaterThan(10)
  expect(commits[0].end_s).toBe(30)
})

test('successful trim displays server-normalized bounds and commits only once', async ({ page }) => {
  const commits: any[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/clips/clip-1' && route.request().method() === 'PATCH') {
      commits.push(route.request().postDataJSON())
      await route.fulfill({ json: { ...clip, start_s: 12, end_s: 28, duration_s: 16, user_trimmed: true } })
    } else if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') await route.fulfill({ json: job })
    else if (path === '/api/jobs/job-1/clips') await route.fulfill({ json: [clip] })
    else if (path === '/api/caption-styles' || path === '/api/clips/clip-1/words') await route.fulfill({ json: [] })
    else if (path === '/api/clips/clip-1/caption-plan') await route.fulfill({ json: { groups: [] } })
    else await route.fulfill({ status: 404, json: { detail: 'Not found' } })
  })
  await page.goto('/jobs/job-1/clips')
  await expect(page.getByText('00:10.00 → 00:30.00')).toBeVisible()
  const handle = page.getByRole('button', { name: 'Drag start of clip' })
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2 + 40, box!.y + box!.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByText('00:12.00 → 00:28.00')).toBeVisible()
  expect(commits).toHaveLength(1)
  expect(commits[0].start_s).toBeGreaterThan(10)
  expect(commits[0].start_s).not.toBe(12)
  expect(commits[0].end_s).toBe(30)
})
