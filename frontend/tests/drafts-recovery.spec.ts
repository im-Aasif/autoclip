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

test('campaign drafts survive switching and navigation until explicitly discarded', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/settings') await route.fulfill({ json: { campaign_features_enabled: true } })
    else if (path === '/api/campaigns') await route.fulfill({ json: [campaign] })
    else await route.fulfill({ json: [] })
  })
  await page.goto('/campaigns')
  const name = page.getByLabel('Name', { exact: true })
  await name.fill('Unsaved campaign')
  await page.getByRole('button', { name: 'New campaign' }).click()
  await expect(name).toHaveValue('Unsaved campaign')
  await page.getByRole('button', { name: 'Existing' }).click()
  await expect(name).toHaveValue('Unsaved campaign')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL('/campaigns')
  await expect(name).toHaveValue('Unsaved campaign')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Existing' }).click()
  await expect(name).toHaveValue('Existing')
})

test('an active caption edit is guarded before blur and saved with its final value', async ({ page }) => {
  const { saves } = await mockReview(page)
  await page.goto('/jobs/job-1/clips')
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
  await page.getByRole('button', { name: 'Save edits' }).click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0].words[0].text).toBe('Corrected')
})

test('transcript fetch failure is visible and retry loads words', async ({ page }) => {
  await mockReview(page, true)
  await page.goto('/jobs/job-1/clips')
  await expect(page.getByText('Could not load the transcript.')).toBeVisible()
  await expect(page.getByText('No transcript for this clip yet.')).not.toBeVisible()
  await page.getByRole('button', { name: 'Retry transcript' }).click()
  await expect(page.getByRole('button', { name: 'Hello', exact: true })).toBeVisible()
})

for (const status of [404, 503]) {
  test(`progress fetch ${status} is visible and retry recovers`, async ({ page }) => {
    let recover = false
    // Keep SSE inert: no reconnects or snapshots can mask the failed GET.
    await page.addInitScript(() => {
      class SilentEventSource {
        onopen = null
        onerror = null
        addEventListener() {}
        close() {}
      }
      Object.defineProperty(window, 'EventSource', { value: SilentEventSource })
    })
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/system') await route.fulfill({ json: system })
      else if (path === '/api/jobs/job-1') {
        if (!recover) await route.fulfill({ status, json: { detail: 'Job unavailable' } })
        else await route.fulfill({ json: job })
      } else await route.fulfill({ status: 404, json: { detail: 'Not found' } })
    })
    await page.goto('/jobs/job-1')
    await expect(page.getByText(status === 404 ? 'Job not found.' : 'Job is unavailable right now. Please try again.')).toBeVisible()
    recover = true
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'Test source' })).toBeVisible()
  })
}

test('a failed terminal reconciliation does not restart polling or show a disconnect', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => {
    class MockEventSource extends EventTarget {
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        super()
        ;(window as any).latestStream = this
      }
      close() {}
    }
    Object.defineProperty(window, 'EventSource', { value: MockEventSource })
  })
  let terminal = false
  let terminalGets = 0
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') {
      if (terminal) {
        terminalGets++
        await route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
      } else await route.fulfill({ json: job })
    } else await route.fulfill({ status: 404, json: { detail: 'Not found' } })
  })
  await page.goto('/jobs/job-1')
  // The rendered initial snapshot confirms the current mount's GET has completed.
  await expect(page.getByRole('heading', { name: 'Test source' })).toBeVisible()
  terminal = true
  await page.evaluate(() => {
    const stream = (window as any).latestStream
    stream.dispatchEvent(new MessageEvent('failed', { data: JSON.stringify({ error: 'Pipeline failed' }) }))
    stream.onerror?.()
  })
  await expect.poll(() => terminalGets).toBe(1)
  await expect(page.getByText('Pipeline failed')).toBeVisible()
  await page.clock.fastForward(60000)
  expect(terminalGets).toBe(1)
  await expect(page.getByText('Live updates disconnected')).not.toBeVisible()
})
