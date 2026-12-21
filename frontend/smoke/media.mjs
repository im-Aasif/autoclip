import { chromium, expect } from '@playwright/test'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', r => { if (!r.ok() && r.status() >= 400) console.warn(r.status(), r.url()) })
  await page.goto(process.argv[2] + '/jobs/sample/clips')
  const player = page.locator('.stage .player video')
  const canvas = page.locator('.stage .player canvas')
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sample', exact: true })).toBeVisible()
  await expect.poll(() => player.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(page.locator('.caption')).toContainText(/sample/i)
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  expect(await player.evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(1.5)

  // Compare decoded frames, not only the crop metadata. Check both panels
  // away from the caption, then count light caption pixels before/during speech.
  async function sample(locator, seconds) {
    return locator.evaluate(async (element, t) => {
      const c = document.createElement('canvas')
      c.width = 180; c.height = 320
      if (element instanceof HTMLVideoElement) {
        element.pause()
        const seeked = new Promise(resolve => element.addEventListener('seeked', resolve, { once: true }))
        element.currentTime = t
        await seeked
      }
      const ctx = c.getContext('2d')
      ctx.drawImage(element, 0, 0, c.width, c.height)
      const data = ctx.getImageData(0, 0, c.width, c.height).data
      let bright = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] + data[i+1] + data[i+2] > 420) bright++
      function color(y) {
        const [r, , b] = ctx.getImageData(90, y, 1, 1).data
        return r > 170 ? 'red' : b > 170 ? 'blue' : 'other'
      }
      return { top: color(64), bottom: color(224), bright }
    }, seconds)
  }
  async function compare(bottom, top = 'red', alternate = false) {
    const expected = { top, bottom }
    await expect.poll(() => sample(canvas)).toMatchObject(expected)
    const previewButtons = page.getByRole('region', { name: 'Batch export results' }).getByRole('button', { name: 'Preview', exact: true })
    const completedBefore = await previewButtons.count()
    const enqueued = page.waitForResponse(r => r.url().endsWith('/export-tasks') && r.request().method() === 'POST')
    await page.getByText('Export this clip').click()
    expect((await enqueued).status()).toBe(202)
    if (!completedBefore) await page.reload() // server-owned work survives losing the Review instance
    await expect.poll(() => previewButtons.count(), { timeout: 45000 }).toBeGreaterThan(completedBefore)
    const previewButton = previewButtons.last()
    const srt = await page.getByRole('link', { name: 'Subtitles', exact: true }).last().getAttribute('href')
    const subtitles = await page.request.get(new URL(srt, page.url()).href)
    expect(await subtitles.text()).toMatch(
      alternate ? /00:00:01,000.*00:00:01,900/ : /00:00:00,500.*00:00:01,400/,
    )
    await previewButton.click()
    const rendered = page.locator('dialog video')
    await expect.poll(() => rendered.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2)
    const before = await sample(rendered, .1)
    const during = await sample(rendered, alternate ? 1.4 : .9)
    expect(before).toMatchObject(expected)
    expect(during.bright).toBeGreaterThan(before.bright)
    await page.getByRole('dialog').getByText('Close').click()
    console.log('Verified preview and export:', expected)
  }
  await compare('red')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await page.getByRole('button', { name: 'Compare cuts', exact: true }).click()
  const comparison = page.getByRole('dialog', { name: 'Compare alternate cuts' })
  await comparison.getByRole('button', { name: /^Alternate 1:/ }).click()
  await expect.poll(() => sample(comparison.locator('canvas'))).toMatchObject({ top: 'blue', bottom: 'blue' })
  await comparison.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(comparison.locator('.caption')).toContainText(/sample/i)
  await comparison.getByRole('button', { name: 'Pause', exact: true }).click()
  // Preview alone must leave the saved clip and previous export unchanged.
  const before = await (await page.request.get(process.argv[2] + '/api/clips/moment')).json()
  expect(before.start_s).toBe(1)
  expect(before.exports).toHaveLength(1)
  await comparison.getByRole('button', { name: 'Apply alternate cut', exact: true }).click()
  await expect(comparison).not.toBeVisible()
  await compare('blue', 'blue', true)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByText('Save split layout').click()
  await expect(page.getByText('Use standard layout')).toBeVisible()
  await compare('blue', 'red', true)
  const reviewedBefore = await (await page.request.get(process.argv[2] + '/api/clips/moment')).json()
  await page.getByRole('button', { name: 'Create from transcript', exact: true }).click()
  const manual = page.getByRole('dialog', { name: 'Create transcript clip' })
  await manual.getByLabel('Clip title (optional)', { exact: true }).fill('Manual source range')
  await manual.getByRole('button', { name: 'Preview transcript range', exact: true }).click()
  await expect(manual.getByRole('button', { name: 'Create clip', exact: true })).toBeEnabled()
  await manual.getByRole('button', { name: 'Create clip', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Select clip 2: Manual source range', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await (await page.request.get(process.argv[2] + '/api/clips/moment')).json()).toEqual(reviewedBefore)
  await page.getByRole('button', { name: 'Captions', exact: true }).click()
  await page.getByRole('button', { name: 'Create reusable caption style', exact: true }).click()
  const custom = page.getByRole('dialog', { name: 'Reusable caption style' })
  await custom.getByLabel('Style name', { exact: true }).fill('Smoke custom style')
  await custom.getByLabel('Size (% of frame height)', { exact: true }).fill('4')
  await custom.getByRole('button', { name: 'Save reusable style', exact: true }).click()
  await expect(custom).not.toBeVisible()
  await page.getByLabel('Caption style', { exact: true }).selectOption({ label: 'Smoke custom style' })
  const previous = await page.getByRole('button', { name: 'Preview', exact: true }).count()
  await page.getByRole('button', { name: 'Export this clip', exact: true }).click()
  await expect.poll(() => page.getByRole('button', { name: 'Preview', exact: true }).count(), { timeout: 45000 }).toBe(previous + 1)
  await page.getByRole('button', { name: 'Preview', exact: true }).last().click()
  const customRender = page.getByRole('dialog', { name: 'Export history' }).locator('video')
  await expect.poll(() => customRender.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2)
  const customFrame = await sample(customRender, .3)
  expect(customFrame).toMatchObject({ top: 'blue', bottom: 'blue' })
  expect(customFrame.bright).toBeGreaterThan(0)
  console.log('Verified manual transcript clip and saved custom style render')
  expect(errors).toEqual([])
} finally { await browser.close() }
