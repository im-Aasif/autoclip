import { expect, test, type Page } from '@playwright/test'

const base = { job_id: 'job', start_s: 10, end_s: 30, duration_s: 20, start_word: 0,
  end_word: 1, hook: '', score: 90, reason: 'Reason', status: 'kept', revision: 0,
  user_trimmed: false, visual_review_required: false, visual_review_status: 'pending',
  caption_style: 'bold_pop', ratio: '9:16', layout: null, exports: [] as any[] }
const record = (id: string) => ({ id: `export-${id}`, clip_id: id, ratio: '9:16', style: 'bold_pop',
  size_bytes: 123, created_at: '2026-01-01T00:00:00Z', title: 'Snapshot title', has_snapshot: true,
  download_url: `/api/exports/export-${id}/download`, subtitle_download_url: null })

async function mock(page: Page) {
  const clips = [{ ...base, id: 'one', title: 'First moment', rank: 1 },
    { ...base, id: 'two', title: 'Second moment', rank: 2 }]
  const tasks: any[] = [], posts: any[] = [], retries: string[] = [], suggestions: string[] = []
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    let data: unknown
    const match = path.match(/^\/api\/clips\/(one|two)\/export-tasks$/)
    const control = path.match(/^\/api\/export-tasks\/([^/]+)\/(cancel|retry)$/)
    if (match) {
      const body = request.postDataJSON()
      posts.push({ clip: match[1], ...body })
      let task = tasks.find(t => t.key === body.request_id)
      if (!task) {
        const clip = clips.find(c => c.id === match[1])!
        task = { id: `task-${tasks.length}`, key: body.request_id, clip_id: clip.id, job_id: 'job',
          title: clip.title, clip_revision: clip.revision, ratio: body.ratio, style: body.style,
          status: 'queued', stage: 'queued', progress: 0, error: null, cancel_requested: false,
          attempts: 0, created_at: '', updated_at: '', record: null }
        tasks.push(task)
      }
      data = task
    } else if (control) {
      const task = tasks.find(t => t.id === control[1])
      if (control[2] === 'retry') retries.push(task.id)
      Object.assign(task, { status: control[2] === 'cancel' ? 'cancelled' : 'queued', error: null, progress: 0 })
      data = task
    } else if (path === '/api/jobs/job/export-tasks') data = tasks
    else if (path === '/api/jobs/job') data = { id: 'job', status: 'done', warnings: [], source: { has_video: false, duration_s: 60 } }
    else if (path === '/api/jobs/job/clips') data = clips
    else if (path === '/api/clips/one/captions') {
      Object.assign(clips[0], request.postDataJSON(), { revision: clips[0].revision + 1 })
      data = clips[0]
    } else if (path.endsWith('/post-suggestion')) {
      suggestions.push(path)
      data = { text: 'Snapshot suggestion' }
    } else if (path === '/api/caption-styles' || path.endsWith('/words')) data = []
    else if (path.endsWith('/caption-plan')) data = { groups: [] }
    else { await route.fulfill({ status: 404, json: { detail: 'Not found' } }); return }
    await route.fulfill({ json: data })
  })
  await page.goto('/jobs/job/clips')
  return { tasks, clips, posts, retries, suggestions }
}

test('batch queue survives reload, permits edits during render, and retries frozen requests', async ({ page }) => {
  const { tasks, posts, retries } = await mock(page)
  await page.getByRole('button', { name: 'Export kept' }).click()
  await expect.poll(() => posts.length).toBe(2)
  await expect(page.getByRole('button', { name: 'Export kept' })).toBeEnabled()
  Object.assign(tasks[0], { status: 'running', stage: 'rendering', progress: .4 })
  await expect(page.getByText('rendering · 40%')).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('button', { name: '1:1', exact: true }).click()
  Object.assign(tasks[0], { status: 'failed', error: 'Encoder exploded' })
  Object.assign(tasks[1], { status: 'done', progress: 1, record: record('two') })
  await page.reload()
  const region = page.getByRole('region', { name: 'Batch export results' })
  await expect(region.getByText('Encoder exploded')).toBeVisible()
  await expect(region.getByRole('link', { name: 'Download', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Retry failed' }).click()
  await expect.poll(() => retries).toEqual(['task-0'])
  expect(tasks[0].ratio).toBe('9:16') // retry is the old snapshot, not the new 1:1 edit
  expect(posts).toHaveLength(2)
  for (const post of posts) expect(post).not.toHaveProperty('write_srt')
  Object.assign(tasks[0], { status: 'done', progress: 1, record: record('one') })
  await expect(page.locator('a[href="/api/exports/export-one/download"]').first()).toBeVisible()
  // The newer revision remains kept, not falsely marked exported by the old task.
  await expect(page.getByRole('button', { name: 'Select clip 1: First moment' })).toContainText('kept')
})

test('queued cancellation and retry are server-owned and survive remount', async ({ page }) => {
  const { tasks } = await mock(page)
  await page.getByRole('button', { name: 'Export this clip' }).click()
  await expect.poll(() => tasks.length).toBe(1)
  await page.getByRole('button', { name: 'Cancel export', exact: true }).click()
  await page.reload()
  await expect(page.getByRole('region', { name: 'Batch export results' })).toContainText('cancelled')
  await page.getByRole('button', { name: 'Retry export', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Cancel export', exact: true })).toBeVisible()
  expect(tasks).toHaveLength(1)
})

test('uncertain enqueue retries use the same idempotency key', async ({ page }) => {
  const { posts, tasks } = await mock(page)
  let first = true
  await page.route('**/api/clips/one/export-tasks', async route => {
    if (first) {
      first = false
      posts.push({ clip: 'one', ...route.request().postDataJSON() })
      await route.fulfill({ status: 503, json: { detail: 'Connection lost' } })
    } else await route.fallback()
  })
  await page.getByRole('button', { name: 'Export this clip' }).click()
  await expect(page.getByRole('alert')).toContainText('Could not confirm enqueue')
  await page.getByRole('button', { name: 'Retry enqueue' }).click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[0].request_id).toBe(posts[1].request_id)
  expect(tasks).toHaveLength(1)
})

test('publishing suggestions target the selected export snapshot', async ({ page }) => {
  const { tasks, suggestions } = await mock(page)
  await page.getByRole('button', { name: 'Export this clip' }).click()
  await expect.poll(() => tasks.length).toBe(1)
  Object.assign(tasks[0], { status: 'done', progress: 1, record: record('one') })
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  await page.getByText('Publish to TikTok', { exact: true }).click()
  await page.getByRole('button', { name: 'Generate caption and hashtags' }).click()
  await expect(page.getByText('Snapshot suggestion')).toBeVisible()
  expect(suggestions).toEqual(['/api/exports/export-one/post-suggestion'])
})
