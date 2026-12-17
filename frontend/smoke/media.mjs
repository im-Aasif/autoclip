import { chromium, expect } from '@playwright/test'

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', r => { if (!r.ok() && r.status() >= 400) console.warn(r.status(), r.url()) })
  await page.goto(process.argv[2] + '/jobs/sample/clips')
  const player = page.locator('.player video')
  const canvas = page.locator('.player canvas')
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
  async function compare(bottom) {
    const expected = { top: 'red', bottom }
    await expect.poll(() => sample(canvas)).toMatchObject(expected)
    await page.getByText('Export this clip').click()
    await expect(page.getByText('Preview', { exact: true })).toBeVisible({ timeout: 45000 })
    const srt = await page.getByRole('link', { name: 'Subtitles', exact: true }).getAttribute('href')
    const subtitles = await page.request.get(new URL(srt, page.url()).href)
    expect(await subtitles.text()).toMatch(/00:00:00,500.*00:00:01,400/)
    await page.getByText('Preview', { exact: true }).click()
    const rendered = page.locator('dialog video')
    await expect.poll(() => rendered.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2)
    const before = await sample(rendered, .1)
    const during = await sample(rendered, .9)
    expect(before).toMatchObject(expected)
    expect(during.bright).toBeGreaterThan(before.bright)
    await page.getByRole('dialog').getByText('Close').click()
    console.log('Verified preview and export:', expected)
  }
  await compare('red')
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByText('Save split layout').click()
  await expect(page.getByText('Use standard layout')).toBeVisible()
  await compare('blue')
  expect(errors).toEqual([])
} finally { await browser.close() }
