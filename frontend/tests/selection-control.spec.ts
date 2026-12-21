import { expect, test, type Page } from '@playwright/test'

const original = { id: 'clip', job_id: 'job', rank: 1, start_s: 1, end_s: 3.8, duration_s: 2.8,
  start_word: 1, end_word: 3, title: 'Reviewed clip', hook: '', score: 90, reason: 'Reason',
  status: 'kept', revision: 1, visual_review_required: false, visual_review_status: 'pending',
  user_trimmed: false, caption_style: 'bold_pop', ratio: '9:16', layout: null, exports: [] }
const builtIn = { key: 'bold_pop', label: 'Bold Pop', description: '', preview: { font: 'Anton',
  primary: '#FFFFFF', accent: '#FFE500', outline: '#000000', outlineWidth: 5, allCaps: true,
  sizeRatio: .062, marginRatio: .24, boxed: false, animation: 'scale', maxWords: 4 } }
const words = Array.from({ length: 10 }, (_, index) => ({ index, text: `word${index}`, start: index, end: index + .8, speaker: null }))
async function setup(page: Page, empty = false) {
  const created: any[] = [], regenerated: any[] = [], styled: any[] = []
  const clips = empty ? [] : [{ ...original }]
  const styles: any[] = [{ ...builtIn }]
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    let data: unknown
    if (path === '/api/jobs/job') data = { id: 'job', status: 'done', provider: 'ollama', warnings: [], source: { has_video: false, duration_s: 60 } }
    else if (path === '/api/jobs/job/clips') data = clips
    else if (path === '/api/jobs/job/export-tasks') data = []
    else if (path === '/api/clips/clip/words') data = [{ text: 'Corrected', start: 1, end: 1.8 }]
    else if (path.endsWith('/words')) data = words.slice(1, 4)
    else if (path.endsWith('/caption-plan')) data = { groups: [] }
    else if (path === '/api/jobs/job/transcript') data = { revision: 'frozen', total: words.length, offset: 0, words, min_duration_s: 1, max_duration_s: 4 }
    else if (path === '/api/jobs/job/transcript-clips/preview') {
      const p = request.postDataJSON()
      data = { transcript_revision: 'frozen', start_s: words[p.start_word].start, end_s: words[p.end_word].end,
        duration_s: words[p.end_word].end - words[p.start_word].start, words: words.slice(p.start_word, p.end_word + 1) }
    } else if (path === '/api/jobs/job/transcript-clips') {
      const payload = request.postDataJSON(); created.push(payload)
      const clip = { ...original, id: 'manual', title: payload.title || 'Manual range', origin: 'manual', rank: clips.length + 1, status: 'candidate' }
      clips.push(clip); data = clip
    } else if (path === '/api/jobs/job/regenerate') {
      regenerated.push(request.postDataJSON()); data = { id: 'new-selection', parent_job_id: 'job', status: 'queued' }
    } else if (path === '/api/jobs/new-selection') data = { id: 'new-selection', status: 'done', progress: 1, warnings: [], stage_timings: {}, source: null }
    else if (path === '/api/caption-styles' && request.method() === 'GET') data = styles
    else if (path === '/api/caption-styles') {
      const payload = request.postDataJSON(); styled.push(payload)
      const style = { ...builtIn, key: 'custom_new', custom: true, label: payload.label,
        preview: { ...builtIn.preview, sizeRatio: payload.size_ratio } }
      styles.push(style); data = style
    } else if (path === '/api/clips/clip/captions') {
      Object.assign(clips[0], request.postDataJSON()); data = clips[0]
    } else { await route.fulfill({ status: 404, json: { detail: 'Not found' } }); return }
    await route.fulfill({ json: data })
  })
  await page.goto('/jobs/job/clips')
  return { created, regenerated, styled, clips, styles }
}

test('transcript ranges are previewed then appended without replacing reviewed clips', async ({ page }) => {
  const { created, clips } = await setup(page)
  await page.getByRole('button', { name: 'Create from transcript', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Create transcript clip' })
  await dialog.getByRole('button', { name: 'Word 1: word1', exact: true }).click()
  await dialog.getByRole('button', { name: 'Word 3: word3', exact: true }).click()
  await dialog.getByLabel('Clip title (optional)', { exact: true }).fill('Manual range')
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented
  })).toBe(true)
  await expect(dialog.getByRole('button', { name: 'Create clip', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Preview transcript range', exact: true }).click()
  await expect(dialog.getByText('word1 word2 word3')).toBeVisible()
  expect(created).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Create clip', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Select clip 2: Manual range', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(clips[0]).toMatchObject({ title: 'Reviewed clip', status: 'kept' })
  expect(created[0]).toMatchObject({ transcript_revision: 'frozen', start_word: 1, end_word: 3, title: 'Manual range' })
})

test('a selection with no detected clips can still create a transcript clip', async ({ page }) => {
  await setup(page, true)
  await page.getByRole('button', { name: 'Create from transcript', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Create transcript clip' })
  await dialog.getByLabel('Start word ID').fill('1')
  await dialog.getByLabel('End word ID').fill('3')
  await dialog.getByRole('button', { name: 'Preview transcript range' }).click()
  await dialog.getByRole('button', { name: 'Create clip', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Select clip 1: Manual range', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Export this clip' })).toBeEnabled()
})

test('caption drafts block selection tools; regeneration preserves saved defaults', async ({ page }) => {
  const { regenerated } = await setup(page)
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Corrected', exact: true }).click()
  await page.getByLabel('Caption word', { exact: true }).fill('Draft')
  await page.getByLabel('Caption word', { exact: true }).press('Enter')
  await expect(page.getByRole('button', { name: 'Create from transcript', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Regenerate selection', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Discard edits', exact: true }).click()
  await page.getByRole('button', { name: 'Regenerate selection', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Regenerate selection' })
  await dialog.getByRole('combobox', { name: 'Highlight style', exact: true }).selectOption('gaming')
  await dialog.getByRole('button', { name: 'Create separate selection', exact: true }).click()
  await expect.poll(() => regenerated.length).toBe(1)
  expect(regenerated[0]).toMatchObject({ profile: 'gaming' })
  expect(regenerated[0]).not.toHaveProperty('min_duration_s')
  expect(regenerated[0]).not.toHaveProperty('provider')
  await expect(page).not.toHaveURL(/\/jobs\/job\/clips$/)
})

test('custom styles guard drafts and become reusable without changing the current clip', async ({ page }) => {
  const { styled, clips } = await setup(page)
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Create reusable caption style', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Reusable caption style' })
  await dialog.getByLabel('Style name', { exact: true }).fill('Saved lower third')
  await dialog.getByLabel('Size (% of frame height)', { exact: true }).fill('4')
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented
  })).toBe(true)
  await dialog.getByRole('button', { name: 'Close style editor', exact: true }).click()
  await expect(dialog.getByRole('group', { name: 'Unsaved style draft' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Continue editing style', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save reusable style', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(styled[0]).toMatchObject({ label: 'Saved lower third', base_style: 'bold_pop', size_ratio: .04 })
  expect(clips[0].caption_style).toBe('bold_pop')
  await page.reload()
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByLabel('Caption style', { exact: true }).selectOption('custom_new')
  await expect.poll(() => clips[0].caption_style).toBe('custom_new')
})
