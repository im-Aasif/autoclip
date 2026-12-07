import { expect, test } from '@playwright/test'

test('dropping a file during URL import does not start another ingest', async ({ page }) => {
  const posts: { path: string; body: unknown }[] = []
  let release!: () => void
  const delayed = new Promise<void>((resolve) => { release = resolve })

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST') {
      posts.push({ path, body: path === '/api/sources/upload' ? null : request.postDataJSON() })
      if (path === '/api/sources/youtube') {
        await delayed
        await route.fulfill({ json: { id: 'source-1' } })
      } else if (path === '/api/jobs') {
        await route.fulfill({ json: { id: 'job-1' } })
      } else {
        await route.fulfill({ json: { id: 'unexpected-source' } })
      }
    } else if (['/api/jobs', '/api/campaigns', '/api/providers/status'].includes(path)) {
      await route.fulfill({ json: [] })
    } else {
      await route.fulfill({ status: 404, json: { detail: 'Not found' } })
    }
  })

  await page.goto('/')
  await page.getByLabel('Paste a link').fill('https://youtube.com/watch?v=test')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect.poll(() => posts.length).toBe(1)
  await expect(page.getByRole('button', { name: 'Fetching…' })).toBeDisabled()

  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['video'], 'test.mp4', { type: 'video/mp4' }))
    return data
  })
  const dropResult = await page.getByText('Drop video or audio').evaluate((element, dataTransfer) => {
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })
    const dispatched = element.dispatchEvent(event)
    return { cancelable: event.cancelable, defaultPrevented: event.defaultPrevented, dispatched }
  }, transfer)
  expect(dropResult).toEqual({ cancelable: true, defaultPrevented: true, dispatched: false })
  await transfer.dispose()

  release()
  await expect.poll(() => posts.filter((post) => post.path === '/api/jobs').length).toBeGreaterThan(0)
  await expect(page).toHaveURL('/jobs/job-1')
  expect(posts).toEqual([
    { path: '/api/sources/youtube', body: { url: 'https://youtube.com/watch?v=test', cookies_from_browser: null } },
    { path: '/api/jobs', body: { source_id: 'source-1', settings: {}, campaign_id: null } },
  ])
})
