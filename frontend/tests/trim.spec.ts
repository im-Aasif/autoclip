import { expect, test } from '@playwright/test'

const system = {
  ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false,
}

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
  const handle = page.getByRole('slider', { name: 'Start of clip' })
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
  const handle = page.getByRole('slider', { name: 'Start of clip' })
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
