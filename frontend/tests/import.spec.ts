import { test, expect } from '@playwright/test'

for (const enabled of [false, true]) {
  test(enabled ? 'campaign URL import with overrides' : 'file import without campaign requests', async ({ page }) => {
    const jobs: unknown[] = []
    const paths: string[] = []
    await page.addInitScript(() => {
      Object.defineProperty(window, 'EventSource', { value: class extends EventTarget { close() {} } })
    })
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname
      paths.push(path)
      if (path === '/api/settings') return route.fulfill({ json: { campaign_features_enabled: enabled } })
      if (path === '/api/providers/status') return route.fulfill({ json: [] })
      if (path === '/api/campaigns') return route.fulfill({ json: [
        { id: 'a', name: 'Active', source_urls: [], status: 'active' },
        { id: 'b', name: 'Archived', status: 'archived' },
      ] })
      if (path === '/api/jobs/new') return route.fulfill({ json: { id: 'new', status: 'queued', progress: 0, stage_timings: {}, warnings: [] } })
      if (path === '/api/jobs') jobs.push(route.request().postDataJSON())
      return route.fulfill({ json: { id: path === '/api/jobs' ? 'new' : 'source' } })
    })
    await page.goto('/')
    if (enabled) {
      await page.getByRole('combobox', { name: 'Campaign' }).selectOption('a')
      await expect(page.getByText('Archived')).toHaveCount(0)
      await page.getByLabel('YouTube URL').fill('https://youtu.be/example')
      await page.getByText('Project options', { exact: true }).click()
      await page.getByLabel('Highlight style').selectOption('podcast')
      await page.getByLabel('Min length').fill('20')
      await page.getByLabel('Max length').fill('10')
      await page.getByRole('button', { name: 'Find highlights' }).click()
      await expect(page.getByRole('alert')).toContainText('Minimum length')
      await page.getByLabel('Max length').clear()
    } else {
      await page.locator('input[type=file]').setInputFiles({ name: 'sample.mp4', mimeType: 'video/mp4', buffer: Buffer.from('mock') })
    }
    await page.getByRole('button', { name: 'Find highlights' }).click()
    await expect(page).toHaveURL('/jobs/new')
    await expect(page.getByText('queued', { exact: true })).toBeVisible()
    expect(paths.includes('/api/campaigns')).toBe(enabled)
    expect(paths.filter(path => path.startsWith('/api/sources/'))).toEqual([enabled ? '/api/sources/youtube' : '/api/sources/upload'])
    expect(jobs).toEqual([{ source_id: 'source', settings: enabled ? { profile: 'podcast', min_duration_s: 20 } : {}, campaign_id: enabled ? 'a' : null }])
  })
}
