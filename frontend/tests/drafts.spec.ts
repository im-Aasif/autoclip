import { expect, test, type Page } from '@playwright/test'

const system = { ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false }
const campaign = { id: 'campaign-1', name: 'Existing', category: 'general', status: 'active',
  objective: '', instructions: '', requirements: [], restrictions: [], unconfirmed: [],
  review_checks: [], source_urls: [], platform_tags: {}, min_duration_s: null, max_duration_s: null }
const clip = { id: 'clip-1', job_id: 'job-1', rank: 1, start_s: 10, end_s: 30,
  duration_s: 20, start_word: 0, end_word: 1, title: 'A clip', hook: '', score: 90,
  reason: 'A good moment', status: 'candidate', user_trimmed: false,
  visual_review_required: false, visual_review_status: 'pending', caption_style: 'default',
  ratio: '9:16', layout: null, exports: [] }
const job = { id: 'job-1', source_id: 'source-1', status: 'running', current_stage: 'transcribe',
  progress: 0.3, error: null, provider: 'openai', warnings: [], created_at: '', updated_at: '',
  started_at: null, finished_at: null, elapsed_s: null, stage_timings: {},
  source: { id: 'source-1', type: 'upload', title: 'Test source', url: null, filename: 'test.mp3',
    channel: null, duration_s: 60, width: null, height: null, fps: null,
    has_audio: true, has_video: false, created_at: '' } }
const words = [{ text: 'Hello', start: 10, end: 11 }]

async function mockReview(page: Page, failWords = false) {
  let wordGets = 0
  const saves: any[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') await route.fulfill({ json: job })
    else if (path === '/api/jobs/job-1/clips') await route.fulfill({ json: [clip] })
    else if (path === '/api/caption-styles') await route.fulfill({ json: [] })
    else if (path === '/api/clips/clip-1/words') {
      wordGets++
      if (failWords && wordGets === 1) await route.fulfill({ status: 503, json: { detail: 'Transcript unavailable' } })
      else await route.fulfill({ json: words })
    } else if (path === '/api/clips/clip-1/captions' && route.request().method() === 'PATCH') {
      saves.push(route.request().postDataJSON())
      await route.fulfill({ json: clip })
    } else if (path === '/api/clips/clip-1/caption-plan') await route.fulfill({ json: { groups: [] } })
    else await route.fulfill({ status: 404, json: { detail: 'Not found' } })
  })
  return { saves }
}

async function videoReview(page: Page) {
  await mockReview(page)
  await page.route('**/api/jobs/job-1', route => route.fulfill({ json: {
    ...job, source: { ...job.source, has_video: true },
  } }))
  await page.route('**/api/jobs/job-1/clips', route => route.fulfill({ json: [
    clip, { ...clip, id: 'clip-2', title: 'Second moment' },
  ] }))
  await page.goto('/jobs/job-1/clips')
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const width = page.getByLabel('facecam width (%)')
  await width.fill('44')
  return width
}

test('quick review keeps the rationale and saves decisions without editing controls', async ({ page }) => {
  await mockReview(page)
  await page.route('**/api/clips/clip-1', route => route.fulfill({ json: {
    ...clip, ...route.request().postDataJSON(),
  } }))
  await page.goto('/jobs/job-1/clips')
  await page.getByText('Quick review', { exact: true }).click()
  await expect(page.getByText(clip.reason)).toBeVisible()
  await expect(page.getByText('Caption style', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Keep', exact: true }).click()
  await expect(page.getByText('1 clips · 1 kept')).toBeVisible()
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
  await page.getByText('Advanced editing').click()
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await expect(page.getByText('Caption style', { exact: true })).toBeVisible()
})

test('layout save locks editing until the response and resumes navigation', async ({ page }) => {
  const width = await videoReview(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/clips/clip-1/layout', async route => {
    await pending
    await route.fulfill({ json: { ...clip, layout: route.request().postDataJSON().layout } })
  })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('dialog').getByText('Save', { exact: true }).click()
  await expect(width).toBeDisabled()
  await expect(page).toHaveURL('/jobs/job-1/clips')
  release()
  await expect(page).toHaveURL('/settings')
})

test('layout drafts guard refresh, clip switches and navigation', async ({ page }) => {
  const width = await videoReview(page)
  expect(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true)
  await page.getByText('Second moment', { exact: true }).click()
  const prompt = page.getByRole('dialog')
  await prompt.getByText('Cancel').click()
  await expect(width).toHaveValue('44')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await prompt.getByText('Cancel').click()
  await expect(width).toHaveValue('44')
  await page.getByText('Second moment', { exact: true }).click()
  await prompt.getByText('Discard').click()
  await expect(width).toHaveValue('30')
})

test('caption responses and failed layout saves preserve the layout for retry', async ({ page }) => {
  const width = await videoReview(page)
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Hello', exact: true }).click()
  await page.locator('input:focus').fill('Edited')
  await page.getByText('Save edits', { exact: true }).click()
  await expect(width).toHaveValue('44')
  let attempts = 0
  await page.route('**/api/clips/clip-1/layout', route => {
    attempts++
    return attempts === 1 ? route.fulfill({ status: 503, json: { detail: 'Layout unavailable' } })
      : route.fulfill({ json: { ...clip, layout: route.request().postDataJSON().layout } })
  })
  await page.getByText('Second moment', { exact: true }).click()
  const prompt = page.getByRole('dialog')
  await prompt.getByText('Save', { exact: true }).click()
  await expect(prompt).toContainText('Layout unavailable')
  await expect(width).toHaveValue('44')
  await prompt.getByText('Save', { exact: true }).click()
  await expect(width).toHaveValue('30')
})

test('an active caption edit is guarded before blur and saved with its final value', async ({ page }) => {
  const { saves } = await mockReview(page)
  await page.goto('/jobs/job-1/clips')
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Hello', exact: true }).click()
  const input = page.locator('input:focus')
  await input.fill('Corrected')
  const prevented = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(prevented).toBe(true)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL('/jobs/job-1/clips')
  await page.getByRole('dialog').getByText('Cancel').click()
  await page.getByRole('button', { name: 'Save edits' }).click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0].words[0].text).toBe('Corrected')
})

test('transcript fetch failure is visible and retry loads words', async ({ page }) => {
  await mockReview(page, true)
  await page.goto('/jobs/job-1/clips')
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await expect(page.getByText('Could not load the transcript.')).toBeVisible()
  await expect(page.getByText('No transcript for this clip yet.')).not.toBeVisible()
  await page.getByRole('button', { name: 'Retry transcript' }).click()
  await expect(page.getByRole('button', { name: 'Hello', exact: true })).toBeVisible()
})

test('a delayed transcript cannot overwrite the next clip', async ({ page }) => {
  await mockReview(page)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/jobs/job-1/clips', route => route.fulfill({ json: [clip, { ...clip, id: 'clip-2', rank: 2, title: 'Second' }] }))
  await page.route('**/api/clips/clip-1/words', async route => {
    await gate
    await route.fulfill({ json: words })
  })
  await page.route('**/api/clips/clip-2/words', route => route.fulfill({ json: [{ ...words[0], text: 'Goodbye' }] }))
  const started = page.waitForRequest('**/api/clips/clip-1/words')
  await page.goto('/jobs/job-1/clips')
  await started
  await page.getByRole('button', { name: 'Select clip 2: Second' }).click()
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  const current = page.getByRole('button', { name: 'Goodbye' })
  await expect(current).toBeVisible()
  const response = page.waitForResponse('**/api/clips/clip-1/words')
  release()
  await (await response).finished()
  await expect(current).toBeVisible()
  await expect(page.getByRole('button', { name: 'Hello' })).toHaveCount(0)
})
