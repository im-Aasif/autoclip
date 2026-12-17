import { expect, test, type Page } from '@playwright/test'

const system = {
  ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false,
}
const clip = {
  id: 'clip-1', job_id: 'job-1', rank: 1, start_s: 10, end_s: 30,
  duration_s: 20, start_word: 0, end_word: 1, title: 'First clip', hook: '',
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

async function mockReview(page: Page, options: { rejectTrim?: boolean; normalize?: boolean; wait?: Promise<void>; sourceDuration?: number } = {}) {
  const clips = [
    { ...clip },
    { ...clip, id: 'clip-2', rank: 2, title: 'Second clip', start_s: 35, end_s: 50, duration_s: 15 },
    { ...clip, id: 'clip-3', rank: 3, title: 'Third clip', start_s: 40, end_s: 55, duration_s: 15 },
  ]
  const patches: { id: string; body: Record<string, any> }[] = []
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const match = path.match(/^\/api\/clips\/([^/]+)$/)
    if (match && request.method() === 'PATCH') {
      const body = request.postDataJSON()
      patches.push({ id: match[1], body })
      if (options.wait && 'start_s' in body) await options.wait
      if (options.rejectTrim && 'start_s' in body) {
        await route.fulfill({ status: 422, json: { detail: 'Trim rejected by server' } })
      } else {
        const target = clips.find((item) => item.id === match[1])!
        Object.assign(target, body)
        if (options.normalize && 'start_s' in body) Object.assign(target, { start_s: 12, end_s: 28 })
        target.duration_s = target.end_s - target.start_s
        await route.fulfill({ json: target })
      }
    } else if (path === '/api/system') await route.fulfill({ json: system })
    else if (path === '/api/jobs/job-1') await route.fulfill({ json: { ...job, source: { ...job.source, duration_s: options.sourceDuration ?? 60 } } })
    else if (path === '/api/jobs/job-1/clips') await route.fulfill({ json: clips })
    else if (path === '/api/caption-styles' || /\/words$/.test(path)) await route.fulfill({ json: [] })
    else if (/\/caption-plan$/.test(path)) await route.fulfill({ json: { groups: [] } })
    else await route.fulfill({ status: 404, json: { detail: 'Unexpected request' } })
  })
  await page.goto('/jobs/job-1/clips')
  await expect(page.getByRole('slider', { name: 'Start of clip' })).toBeVisible()
  return { clips, patches }
}

test('clicking ranked clips replaces the player and targets edits at the selected clip', async ({ page }) => {
  const { clips, patches } = await mockReview(page)
  for (const index of [1, 2, 0, 1]) {
    const selected = clips[index]
    const row = page.getByRole('button', { name: `Select clip ${index + 1}: ${selected.title}` })
    await row.click()
    await expect(row).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('video')).toHaveCount(1)
    await expect(page.locator('video')).toHaveJSProperty('currentTime', selected.start_s)
    await expect(page.getByRole('slider', { name: 'Start of clip' })).toHaveAttribute('aria-valuenow', String(selected.start_s))
  }
  await page.getByRole('slider', { name: 'Start of clip' }).press('ArrowRight')
  await expect.poll(() => patches.map(patch => patch.id)).toEqual(['clip-2'])
})

test('keyboard trim persists both edges and exposes valid slider bounds', async ({ page }) => {
  const { patches } = await mockReview(page)
  const start = page.getByRole('slider', { name: 'Start of clip' })
  const end = page.getByRole('slider', { name: 'End of clip' })
  await expect(start).toHaveAttribute('aria-valuenow', '10')
  await expect(end).toHaveAttribute('aria-valuenow', '30')
  await start.focus()
  await expect(start).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => patches.length).toBe(1)
  expect(patches[0].id).toBe('clip-1')
  expect(patches[0].body.start_s).toBeGreaterThan(10)
  expect(patches[0].body.end_s).toBe(30)
  await expect(start).toHaveAttribute('aria-valuenow', String(patches[0].body.start_s))
  await expect(start).toHaveAttribute('aria-disabled', 'false')
  await expect(start).toBeFocused()
  await end.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => patches.length).toBe(2)
  expect(patches[1].id).toBe('clip-1')
  expect(patches[1].body.start_s).toBe(patches[0].body.start_s)
  expect(patches[1].body.end_s).toBeLessThan(30)
  await expect(end).toHaveAttribute('aria-valuenow', String(patches[1].body.end_s))
  expect(Number(await start.getAttribute('aria-valuemax'))).toBeLessThan(patches[1].body.end_s)
  expect(Number(await end.getAttribute('aria-valuemin'))).toBeGreaterThan(patches[1].body.start_s)
  expect(Number(await start.getAttribute('aria-valuemin'))).toBeGreaterThanOrEqual(0)
  expect(Number(await end.getAttribute('aria-valuemax'))).toBeLessThanOrEqual(60)
  await page.reload()
  await expect(start).toHaveAttribute('aria-valuenow', String(patches[0].body.start_s))
  await expect(end).toHaveAttribute('aria-valuenow', String(patches[1].body.end_s))
})

test('rejected keyboard trim restores saved slider values', async ({ page }) => {
  const { patches } = await mockReview(page, { rejectTrim: true })
  const start = page.getByRole('slider', { name: 'Start of clip' })
  const end = page.getByRole('slider', { name: 'End of clip' })
  await start.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('Trim rejected by server')).toBeVisible()
  await expect(start).toHaveAttribute('aria-valuenow', '10')
  await expect(end).toHaveAttribute('aria-valuenow', '30')
  await expect(start).toHaveAttribute('aria-disabled', 'false')
  await expect(start).toBeFocused()
  await expect(page.getByText('00:10.00 → 00:30.00')).toBeVisible()
  expect(patches).toHaveLength(1)
  expect(patches[0].id).toBe('clip-1')
  expect(patches[0].body.start_s).toBeGreaterThan(10)
})

test('keyboard trim displays server-normalized bounds and blocks input while saving', async ({ page }) => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  const { patches } = await mockReview(page, { normalize: true, wait })
  const start = page.getByRole('slider', { name: 'Start of clip' })
  const end = page.getByRole('slider', { name: 'End of clip' })
  await start.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => patches.length).toBe(1)
  await expect(start).toHaveAttribute('aria-disabled', 'true')
  await expect(start).toBeFocused()
  await page.keyboard.press('ArrowRight')
  expect(patches).toHaveLength(1)
  release()
  await expect(start).toHaveAttribute('aria-valuenow', '12')
  await expect(end).toHaveAttribute('aria-valuenow', '28')
  await expect(page.getByText('00:12.00 → 00:28.00')).toBeVisible()
  expect(patches[0].body.start_s).not.toBe(12)
  await expect(start).toHaveAttribute('aria-disabled', 'false')
  await expect(start).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => patches.length).toBe(2)
  expect(patches[1].body.start_s).toBeGreaterThan(12)
  expect(patches[1].body.end_s).toBe(28)
})

test('keyboard steps and endpoints respect both handle bounds', async ({ page }) => {
  const { patches } = await mockReview(page, { sourceDuration: 35 })
  const start = page.getByRole('slider', { name: 'Start of clip' })
  const end = page.getByRole('slider', { name: 'End of clip' })
  let count = 0
  const adjust = async (slider: typeof start, key: string, startValue: number, endValue: number) => {
    await slider.focus()
    await page.keyboard.press(key)
    await expect.poll(() => patches.length).toBe(++count)
    await expect(slider).toHaveAttribute('aria-disabled', 'false')
    await expect(slider).toBeFocused()
    expect(patches[count - 1].body).toMatchObject({ start_s: startValue, end_s: endValue })
    await expect(start).toHaveAttribute('aria-valuenow', String(startValue))
    await expect(end).toHaveAttribute('aria-valuenow', String(endValue))
  }
  await adjust(start, 'ArrowUp', 10.1, 30)
  await adjust(start, 'ArrowDown', 10, 30)
  await adjust(start, 'PageUp', 11, 30)
  await adjust(start, 'PageDown', 10, 30)
  await adjust(start, 'Home', 5, 30)
  await adjust(start, 'End', 29, 30)
  await page.keyboard.press('ArrowUp')
  expect(patches).toHaveLength(count)
  await adjust(end, 'End', 29, 35)
  await page.keyboard.press('ArrowUp')
  expect(patches).toHaveLength(count)
  await adjust(end, 'Home', 29, 30)
  await page.keyboard.press('ArrowDown')
  expect(patches).toHaveLength(count)
})

test('rows select with Enter and Space and expose independent keyboard actions', async ({ page }) => {
  const { patches } = await mockReview(page)
  const row = (title: string) => page.locator('li').filter({ hasText: title })
  const first = row('First clip')
  const second = row('Second clip')
  const third = row('Third clip')
  const secondSelect = second.getByRole('button', { name: /Select clip.*Second clip/ })
  const thirdSelect = third.getByRole('button', { name: /Select clip.*Third clip/ })
  await secondSelect.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('00:35.00 → 00:50.00')).toBeVisible()
  await thirdSelect.focus()
  await page.keyboard.press('Space')
  await expect(page.getByText('00:40.00 → 00:55.00')).toBeVisible()
  await expect(page.locator('button button, [role="button"] button')).toHaveCount(0)

  // Focus the unselected row's selection control and reach its actions by Tab.
  await first.getByRole('button', { name: /Select clip.*First clip/ }).focus()
  await page.keyboard.press('Tab')
  const keep = first.getByRole('button', { name: 'Keep clip 1: First clip' })
  await expect(keep).toBeFocused()
  await expect(keep.locator('..')).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect.poll(() => patches.length).toBe(1)
  expect(patches[0]).toEqual({ id: 'clip-1', body: { status: 'kept' } })
  await expect(keep).toBeEnabled()
  await page.keyboard.press('Tab')
  const drop = first.getByRole('button', { name: 'Drop clip 1: First clip' })
  await expect(drop).toBeFocused()
  await expect(drop.locator('..')).toHaveCSS('opacity', '1')
  await page.keyboard.press('Space')
  await expect.poll(() => patches.length).toBe(2)
  expect(patches[1]).toEqual({ id: 'clip-1', body: { status: 'discarded' } })
  await expect(page.getByText('00:40.00 → 00:55.00')).toBeVisible()
})
