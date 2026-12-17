import { expect, test, type Page } from '@playwright/test'

const clip = { id: 'clip', job_id: 'job', rank: 1, start_s: 10, end_s: 30, duration_s: 20,
  start_word: 0, end_word: 1, title: 'Reviewed clip', hook: '', score: 90, reason: 'Reason',
  status: 'kept', user_trimmed: false, visual_review_required: false, visual_review_status: 'pending',
  caption_style: 'bold_pop', ratio: '9:16', layout: null, exports: [] }
const words = [{ text: 'Corrected', start: 10, end: 11 }]
const alternate = { ...clip, start_s: 8, end_s: 32, duration_s: 24 }
const cuts = [{ id: 'original', start_s: 10, end_s: 30, start_word: 0, end_word: 1 },
  { id: 'alt', start_s: 8, end_s: 32, start_word: 0, end_word: 2 }]
async function setup(page: Page, empty = false) {
  const applied: any[] = [], previews: any[] = []
  let current = clip
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let data: unknown
    if (path === '/api/jobs/job') data = { id: 'job', source: { has_video: false, duration_s: 60 }, warnings: [] }
    else if (path === '/api/jobs/job/clips') data = [current]
    else if (path === '/api/caption-styles') data = []
    else if (path === '/api/clips/clip/words') data = words
    else if (path === '/api/clips/clip/caption-plan') data = { groups: [] }
    else if (path === '/api/clips/clip/alternatives') data = { selection_revision: 'revision', cuts: empty ? [] : cuts }
    else if (path === '/api/clips/clip/alternatives/preview') {
      previews.push(route.request().postDataJSON())
      data = { clip: alternate, words, groups: [], crop_path: { segments: [] } }
    } else if (path === '/api/clips/clip/alternatives/apply') {
      applied.push(route.request().postDataJSON())
      current = alternate
      data = current
    } else {
      await route.fulfill({ status: 404, json: { detail: 'Not found' } }); return
    }
    await route.fulfill({ json: data })
  })
  await page.goto('/jobs/job/clips')
  return { applied, previews }
}

test('preview compares without saving; apply sends selection revision and current bounds', async ({ page }) => {
  const { applied, previews } = await setup(page)
  await page.getByRole('button', { name: 'Compare cuts', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Compare alternate cuts' })
  await dialog.getByRole('button', { name: /^Alternate 1:/ }).click()
  await expect(dialog.getByText('Compared with current: 4.0s duration change.')).toBeVisible()
  expect(applied).toHaveLength(0)
  expect(previews[0]).toEqual({ selection_revision: 'revision', cut_id: 'alt', expected_start_s: 10, expected_end_s: 30 })
  await dialog.getByRole('button', { name: 'Play current', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Play current', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Close comparison' }).click()
  expect(applied).toHaveLength(0)
  await page.getByRole('button', { name: 'Compare cuts', exact: true }).click()
  await dialog.getByRole('button', { name: /^Alternate 1:/ }).click()
  await dialog.getByRole('button', { name: 'Apply alternate cut', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  expect(applied).toEqual([previews[0]])
  await expect(page.getByRole('button', { name: 'Select clip 1: Reviewed clip' })).toContainText('24.0s')
})

test('caption drafts block comparison and legacy selections explain missing alternatives', async ({ page }) => {
  await setup(page, true)
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Corrected', exact: true }).click()
  await page.getByLabel('Caption word', { exact: true }).fill('Draft')
  await page.getByLabel('Caption word', { exact: true }).press('Enter')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Compare cuts' })).toBeDisabled()
  await page.getByRole('button', { name: /^Captions/ }).click()
  await page.getByRole('button', { name: 'Discard edits' }).click()
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await page.getByRole('button', { name: 'Compare cuts' }).click()
  await expect(page.getByText('No alternate cuts saved for this selection. Existing jobs are not regenerated.')).toBeVisible()
})

test('failed preview and apply can be retried without losing current selection', async ({ page }) => {
  const { applied } = await setup(page)
  await page.route('**/api/clips/clip/alternatives/preview', async route => {
    await route.fulfill({ status: 503, json: { detail: 'Preview unavailable' } })
    await page.unroute('**/api/clips/clip/alternatives/preview')
  })
  await page.getByRole('button', { name: 'Compare cuts' }).click()
  const dialog = page.getByRole('dialog', { name: 'Compare alternate cuts' })
  await dialog.getByRole('button', { name: /^Alternate 1:/ }).click()
  await expect(dialog.getByRole('alert')).toContainText('Preview unavailable')
  await expect(dialog.getByRole('button', { name: 'Apply alternate cut' })).toBeDisabled()
  await dialog.getByRole('button', { name: /^Alternate 1:/ }).click()
  await page.route('**/api/clips/clip/alternatives/apply', async route => {
    await route.fulfill({ status: 409, json: { detail: 'Selection or trim changed. Reload alternatives.' } })
    await page.unroute('**/api/clips/clip/alternatives/apply')
  })
  await dialog.getByRole('button', { name: 'Apply alternate cut' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Selection or trim changed')
  expect(applied).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Apply alternate cut' }).click()
  await expect(dialog).not.toBeVisible()
  expect(applied).toHaveLength(1)
})
