import { test, expect } from '@playwright/test'

for (const width of [1024, 1280, 1440]) {
  test('projects and source review at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith('/media')) return route.abort()
      return route.fulfill({ json: url.pathname.endsWith('/clips')
        ? [2, 1].map(rank => ({
            id: String(rank), rank, title: 'Clip ' + rank, duration_s: 10,
            start_s: rank, end_s: rank + 10, reason: 'Reason ' + rank,
          }))
        : [{ id: 'demo', status: 'done', source: { title: 'Recording'.repeat(60) } }]
      })
    })
    await page.goto('/projects')
    await page.getByText('Review →').click()
    await expect(page.locator('footer strong')).toHaveText('Clip 1')
    await page.getByRole('button', { name: /Clip 2/ }).click()
    if (width === 1024) await page.getByRole('button', { name: 'Details' }).click()
    await expect(page.getByText('Reason 2')).toBeVisible()
    expect((await page.locator('aside').boundingBox())!.width).toBeGreaterThanOrEqual(320)
    await expect(page.getByText('Open full review ↗')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  })
}
