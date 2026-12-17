import { expect, test } from '@playwright/test'

const system = {
  ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false,
}
const job = {
  id: 'job-1', source_id: 'source-1', status: 'done', current_stage: 'done',
  progress: 1, error: null, provider: 'openai', warnings: [], created_at: '',
  updated_at: '', started_at: null, finished_at: null, elapsed_s: null, stage_timings: {},
  source: { id: 'source-1', type: 'upload', title: 'Test source', url: null,
    filename: 'test.mp3', channel: null, duration_s: 60, width: null, height: null,
    fps: null, has_audio: true, has_video: false, created_at: '' },
}
const baseClip = {
  job_id: 'job-1', start_s: 10, end_s: 30, duration_s: 20, start_word: 0,
  end_word: 1, hook: '', score: 90, reason: 'A good moment', status: 'kept',
  user_trimmed: false, visual_review_required: false, visual_review_status: 'pending',
  caption_style: 'default', ratio: '9:16', layout: null,
}
const record = (id: string, subtitle: string | null) => ({
  id: `export-${id}`, clip_id: id, ratio: '9:16', style: 'default',
  size_bytes: 1234, created_at: '2026-01-01T00:00:00Z',
  download_url: `/api/exports/export-${id}/download`, subtitle_download_url: subtitle,
})

test('batch failures remain actionable after another clip succeeds, and retry only failures', async ({ page }) => {
  const clips = [
    { ...baseClip, id: 'clip-1', rank: 1, title: 'First moment', exports: [] as ReturnType<typeof record>[] },
    { ...baseClip, id: 'clip-2', rank: 2, title: 'Second moment', exports: [] as ReturnType<typeof record>[] },
  ]
  const posts: { id: string; body: any }[] = []
  let releaseFirst!: () => void
  const firstPending = new Promise<void>((resolve) => { releaseFirst = resolve })
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const match = path.match(/^\/api\/clips\/(clip-[12])\/export$/)
    if (match && request.method() === 'POST') {
      const id = match[1]
      posts.push({ id, body: request.postDataJSON() })
      if (id === 'clip-1' && posts.filter((post) => post.id === id).length === 1) {
        await firstPending
        await route.fulfill({ status: 500, json: { detail: 'Encoder exploded' } })
      } else {
        const rendered = { ...record(id, id === 'clip-2' ? '/api/exports/export-clip-2/subtitles' : null), ratio: request.postDataJSON().ratio }
        clips.find((clip) => clip.id === id)!.exports.push(rendered)
        await route.fulfill({ json: rendered })
      }
    } else if (path === '/api/clips/clip-1/captions' && request.method() === 'PATCH') {
      Object.assign(clips[0], request.postDataJSON())
      await route.fulfill({ json: clips[0] })
    } else if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') await route.fulfill({ json: job })
    else if (path === '/api/jobs/job-1/clips') await route.fulfill({ json: clips })
    else if (/^\/api\/clips\/clip-[12]$/.test(path)) {
      await route.fulfill({ status: 503, json: { detail: 'Refresh unavailable' } })
    } else if (path === '/api/caption-styles' || /^\/api\/clips\/clip-[12]\/words$/.test(path)) {
      await route.fulfill({ json: [] })
    } else if (/^\/api\/clips\/clip-[12]\/caption-plan$/.test(path)) {
      await route.fulfill({ json: { groups: [] } })
    } else await route.fulfill({ status: 404, json: { detail: 'Unexpected request' } })
  })

  await page.goto('/jobs/job-1/clips')
  await page.getByRole('button', { name: 'Export kept' }).click()
  try {
    await expect.poll(() => posts.length).toBe(1)
    await expect(page.getByRole('button', { name: 'Export kept' })).toBeDisabled()
    await expect(page.getByRole('button', { name: /rendering|export this clip/i })).toBeDisabled()
  } finally {
    releaseFirst()
  }
  await expect.poll(() => posts.length).toBe(2)
  expect(posts.map((post) => post.id)).toEqual(['clip-1', 'clip-2'])
  for (const post of posts) expect(post.body).not.toHaveProperty('write_srt')
  const results = page.getByRole('region', { name: /batch export results/i })
  await expect(results.getByText('Encoder exploded')).toBeVisible()
  await expect(results.getByText('First moment')).toBeVisible()
  await expect(results.getByText('Second moment')).toBeVisible()
  await expect(page.locator('a[href="/api/exports/export-clip-2/download"]').first()).toBeVisible()
  await expect(page.locator('a[href="/api/exports/export-clip-2/subtitles"]').first()).toBeVisible()
  await expect(page.locator('a[href="/api/exports/export-clip-2/subtitles"]').first()).toHaveAccessibleName(/subtitle|srt/i)
  await expect(page.locator('a[href$=".srt"]')).toHaveCount(0)
  await expect(results.getByText('Encoder exploded')).toBeVisible()
  await page.getByRole('button', { name: 'Select clip 1: First moment' }).click()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('button', { name: '1:1', exact: true }).click()
  await expect.poll(() => clips[0].ratio).toBe('1:1')
  await page.getByRole('button', { name: /retry failed/i }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts.map((post) => post.id)).toEqual(['clip-1', 'clip-2', 'clip-1'])
  expect(posts[2].body).not.toHaveProperty('write_srt')
  expect(posts[2].body.ratio).toBe('1:1')
  await expect(page.locator('a[href="/api/exports/export-clip-1/download"]').first()).toBeVisible()
  await expect(page.locator('a[href$=".srt"]')).toHaveCount(0)
})
