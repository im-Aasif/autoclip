import { test, expect } from '@playwright/test'

test('search and status filter combine, including queued jobs and missing thumbnails', async ({ page }) => {
  await page.route('**/api/settings', route => route.fulfill({ json: {} }))
  await page.route('**/api/jobs/*/thumbnail', route => route.fulfill({ status: 404 }))
  await page.route('**/api/jobs?*', route => route.fulfill({ json: [
    { id: 'a', status: 'done', source: { title: 'Mountain walk', has_video: true } },
    { id: 'b', status: 'queued', source: { title: 'Mountain ride' } },
    { id: 'c', status: 'running', source: { title: 'City walk' } },
  ] }))
  await page.goto('/projects')
  await page.getByRole('searchbox').fill('MOUNTAIN')
  await expect(page.getByText('Mountain walk')).toBeVisible()
  await page.getByRole('button', { name: 'Processing' }).click()
  await expect(page.getByText('Mountain walk')).toHaveCount(0)
  await expect(page.getByText('City walk')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Progress →' })).toHaveAttribute('href', '/jobs/b')
  await page.getByRole('button', { name: 'Failed' }).click()
  await expect(page.getByText('No matching recordings.')).toBeVisible()
})

for (const width of [1024, 1280, 1440]) {
  test('projects and source review at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith('/media')) return route.abort()
      if (url.pathname === '/api/jobs/demo') return route.fulfill({ json: { id: 'demo', warnings: [] } })
      if (!url.pathname.startsWith('/api/jobs')) return route.fulfill({ json: [] })
      return route.fulfill({ json: url.pathname.endsWith('/clips')
        ? [2, 1].map(rank => ({
            id: String(rank), rank, exports: [], ratio: '9:16', title: 'Clip ' + rank, duration_s: 10,
            start_s: rank, end_s: rank + 10, reason: 'Reason ' + rank,
          }))
        : [{ id: 'demo', status: 'done', source: { title: 'Recording'.repeat(60) } }]
      })
    })
    await page.goto('/projects')
    await page.getByText('Review →').click()
    await expect(page.locator('footer strong')).toHaveText('Clip 1')
    await page.getByRole('button', { name: /Select clip 2/ }).click()
    if (width === 1024) await page.getByRole('button', { name: 'Inspector' }).click()
    await expect(page.getByText('Reason 2')).toBeVisible()
    expect((await page.locator('aside').boundingBox())!.width).toBeGreaterThanOrEqual(320)
    await expect(page.getByText('Export this clip')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  })
}
