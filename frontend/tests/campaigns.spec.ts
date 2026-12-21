import { expect, test } from '@playwright/test'

const system = { ready: true, python_version: '3.12', platform: 'test', ffmpeg_version: '7',
  has_libass: true, nvenc_works: false, accel: 'cpu', gpu_name: null,
  compute_type: 'int8', diarization_available: false }
const campaign = { id: 'campaign-1', name: 'Existing', category: 'general', status: 'active',
  objective: '', instructions: '', requirements: [], restrictions: [], unconfirmed: [],
  review_checks: [], source_urls: [], platform_tags: {}, min_duration_s: null, max_duration_s: null }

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

test('disabled campaigns never request campaign data', async ({ page }) => {
  const calls: string[] = []
  await page.route('**/api/**', route => {
    calls.push(new URL(route.request().url()).pathname)
    return route.fulfill({ json: { campaign_features_enabled: false } })
  })
  await page.goto('/campaigns')
  await expect(page.getByText(/Campaign awareness is disabled/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Campaigns' })).toHaveCount(0)
  expect(calls).toEqual(['/api/settings'])
})

test('create, archive and duplicate preserve campaign fields and custom objective', async ({ page }) => {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = []
  await page.route('**/api/settings', route => route.fulfill({ json: { campaign_features_enabled: true } }))
  await page.route('**/api/campaigns**', route => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: [] })
    const body = req.postDataJSON()
    calls.push({ method: req.method(), path: new URL(req.url()).pathname, body })
    return route.fulfill({ json: { ...body, id: body.id || 'created' } })
  })
  await page.goto('/campaigns')
  await page.getByLabel('Name', { exact: true }).fill('Podcast')
  await page.getByRole('combobox', { name: 'Category' }).selectOption('gaming')
  const objective = page.getByLabel('What kind of clips')
  await expect(objective).toHaveValue(/gameplay/)
  await objective.fill('Custom')
  await page.getByRole('combobox', { name: 'Category' }).selectOption('education')
  await page.getByText('More options', { exact: false }).click()
  await page.getByLabel('source urls').fill('one\ntwo')
  await page.getByLabel('Maximum candidates').fill('7')
  await page.getByLabel('Payoff requirement').selectOption('false')
  const save = page.getByRole('button', { name: 'Save campaign' })
  await save.click()
  await expect(page.getByRole('button', { name: 'Podcast' })).toBeVisible()
  expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/campaigns', body: {
    name: 'Podcast', category: 'education', objective: 'Custom', max_clips: 7,
    source_urls: ['one', 'two'], payoff_required: false,
  } })
  await page.getByLabel('Archive campaign').check()
  await save.click()
  await expect(page.getByText('Podcast (archived)')).toBeVisible()
  expect(calls[1]).toMatchObject({ method: 'PUT', path: '/api/campaigns/created', body: { status: 'archived' } })
  await page.getByRole('button', { name: 'Duplicate' }).click()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Podcast copy')
  await save.click()
  await expect.poll(() => calls.length).toBe(3)
  expect(calls[2].method).toBe('POST')
  expect(calls[2].body).not.toHaveProperty('id')
})

test('an older preview cannot replace guidance for a newer draft', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/settings', route => route.fulfill({ json: { campaign_features_enabled: true } }))
  await page.route('**/api/campaigns', route => route.fulfill({ json: [] }))
  await page.route('**/api/campaigns/preview', async route => {
    const { name } = route.request().postDataJSON()
    if (name === 'First') await gate
    await route.fulfill({ json: { core: name, selection_guidance: 'Guidance' } })
  })
  await page.goto('/campaigns')
  const name = page.getByLabel('Name', { exact: true })
  const preview = page.getByRole('button', { name: 'Preview detection instructions' })
  await name.fill('First')
  await preview.click()
  await expect(preview).toBeDisabled()
  await name.fill('Second')
  await preview.click()
  await expect(page.locator('pre')).toContainText('Second')
  const response = page.waitForResponse('**/api/campaigns/preview')
  release()
  await (await response).finished()
  await expect(page.locator('pre')).toContainText('Second')
  await name.fill('Third')
  await expect(page.locator('pre')).toHaveCount(0)
})

test('failed save preserves draft and navigation waits for retry', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let attempts = 0
  await page.route('**/api/settings', route => route.fulfill({ json: { campaign_features_enabled: true } }))
  await page.route('**/api/campaigns', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: [] })
    if (++attempts === 1) return route.fulfill({ status: 400, json: { detail: 'Invalid input' } })
    await gate
    await route.fulfill({ json: { ...campaign, name: 'Draft' } })
  })
  await page.goto('/campaigns')
  const name = page.getByLabel('Name', { exact: true })
  await name.fill('Draft')
  const save = page.getByRole('button', { name: 'Save campaign' })
  await save.click()
  await expect(page.getByRole('alert')).toHaveText('Invalid input')
  await expect(name).toHaveValue('Draft')
  await save.click()
  await expect(name).toBeDisabled()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('status')).toContainText('Please wait')
  release()
  await expect(name).toBeEnabled()
  await expect(page.getByText('Unsaved changes')).toHaveCount(0)
})
