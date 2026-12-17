import { test, expect, type Page } from '@playwright/test'

const job = { id: 'demo', status: 'running', current_stage: 'prepare', progress: 0.1,
  source: { title: 'Test source', duration_s: 125 }, warnings: [], stage_timings: {} }
const endpoint = '**/api/jobs/demo'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    class MockStream extends EventTarget {
      constructor() {
        super()
        Object.assign(window, { stream: this })
      }
      close() {}
    }
    Object.defineProperty(window, 'EventSource', { value: MockStream })
  })
})

async function emit(page: Page, type: string, value: object) {
  await page.evaluate(({ type, value }) => {
    const stream = (window as Window & { stream: EventSource }).stream
    stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(value) }))
  }, { type, value })
}

for (const status of [404, 503]) {
  test(`progress fetch ${status} is visible and retry recovers`, async ({ page }) => {
    let recover = false
    await page.route(endpoint, route => route.fulfill(recover ? { json: job } : { status, json: {} }))
    await page.goto('/jobs/demo')
    await expect(page.getByRole('alert')).toContainText(status === 404 ? 'Job not found.' : 'Job is unavailable')
    recover = true
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading')).toHaveText('Test source')
  })
}

test('terminal failure survives failed reconciliation and stops polling', async ({ page }) => {
  await page.clock.install()
  let requests = 0
  await page.route(endpoint, route => route.fulfill(++requests === 1 ? { json: job } : { status: 503, json: {} }))
  await page.goto('/jobs/demo')
  await expect(page.getByRole('heading')).toBeVisible()
  await emit(page, 'failed', { error: 'Pipeline failed' })
  await expect.poll(() => requests).toBe(2)
  await page.evaluate(() => {
    const stream = (window as Window & { stream: EventSource }).stream
    stream.onerror?.(new Event('error'))
  })
  await page.clock.fastForward(60000)
  await expect(page.getByRole('alert')).toHaveText('Pipeline failed')
  await expect(page.getByText(/Live updates disconnected/)).toHaveCount(0)
  expect(requests).toBe(2)
})

test('early progress beats a stale GET; polling recovers missed completion', async ({ page }) => {
  await page.clock.install()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requests = 0
  await page.route(endpoint, async route => {
    if (++requests === 1) {
      await gate
      return route.fulfill({ json: job })
    }
    return route.fulfill({ json: { ...job, status: 'done', progress: 1 } })
  })
  await page.route('**/api/jobs/demo/clips', route => route.fulfill({ json: [] }))
  await page.goto('/jobs/demo')
  await expect.poll(() => requests).toBe(1)
  await emit(page, 'progress', { stage: 'transcribe', stage_progress: 0.2, overall: 0.4, message: 'Listening' })
  release()
  await expect(page.getByText('40%')).toBeVisible()
  await emit(page, 'snapshot', job)
  await expect(page.getByText(/Listening/)).toBeVisible()
  await page.clock.fastForward(15000)
  await expect(page.getByText('Review clips')).toBeVisible()
  await page.clock.fastForward(1000)
  await expect(page).toHaveURL('/jobs/demo/clips')
})

test('cancel and retry reset the stream and accept lower progress', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ json: job }))
  await page.route('**/api/jobs/demo/cancel', route => route.fulfill({ json: { ...job, status: 'cancelled' } }))
  let attempts = 0
  await page.route('**/api/jobs/demo/retry', route => route.fulfill(++attempts === 1
    ? { status: 409, json: { detail: 'Try later' } }
    : { json: { ...job, status: 'queued', progress: 0 } }))
  await page.goto('/jobs/demo')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('alert')).toHaveText('Try later')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('queued')).toBeVisible()
  await emit(page, 'progress', { stage: 'prepare', stage_progress: 0.2, overall: 0.02, message: 'Restarted' })
  await expect(page.getByText('2%', { exact: true })).toBeVisible()
})
