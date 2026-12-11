import { canvasText, downloadBytes, expect, identifyingTexts, openReplay, recordCanvasText, serveStageExamples, test } from './support.ts'
import { planFrames } from '../src/export/plan.ts'
import { decodeGif } from '../src/export/testing.ts'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../src/contracts/legal.ts'
import { paper as readoutPaper } from '../web/stage/export-style.ts'

// The fixture lasts long enough to offer every clip length.
const id = 'synthetic-clip'
const data = {
  schemaVersion: 1, demo: true, registry: [], days: [],
  sessions: [{
    id, hasUrination: true, durationS: 4, start: '2026-10-12T12:00:00Z', end: '2026-10-12T12:00:04Z',
    voids: [{ index: 0, volumeMl: 24, qAvgMlS: 12, qMaxMlS: 18, flowAvailable: true }],
  }],
}

test('the sparse PNG gives the stage at least 78% of its exported width', async ({ page }, info) => {
  await page.route('**/data/derived.json', route => route.fulfill({ json: data }))
  const replay = await openReplay(page, id)
  await replay.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await replay.getByRole('button', { name: /^PNG/ }).click()
  const bytes = await downloadBytes(await download)
  await info.attach('1600px frame with sparse readouts', { body: bytes, contentType: 'image/png' })
  const size = await page.evaluate(async ({ base64, paper }) => {
    const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    const pixels = ctx.getImageData(0, 1, canvas.width, 1).data
    const rgb = [1, 3, 5].map(i => Number.parseInt(paper.slice(i, i + 2), 16))
    let start = canvas.width
    while (start > 0 && rgb.every((v, c) => pixels[4 * (start - 1) + c] === v)) start--
    return { width: canvas.width, height: canvas.height, rail: canvas.width - start }
  }, { base64: bytes.toString('base64'), paper: readoutPaper })
  expect([size.width, size.height]).toEqual([1600, 1000])
  expect(size.rail).toBeGreaterThan(80)
  expect(size.rail).toBeLessThanOrEqual(size.width * .22)
})
test('the 1600 px Trap PNG contains the complete resting Bristol 3 pile', async ({ page }) => {
  await serveStageExamples(page)
  const replay = await openReplay(page, 'SE-2cad6bce-4fa1-89d9-50a8-3a6a424b0c47')
  await replay.getByLabel('Camera preset').selectOption('trap')
  await replay.getByRole('slider', { name: 'Replay time' }).fill('31.42')
  await replay.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await replay.getByRole('button', { name: /^PNG/ }).click()
  const bytes = await downloadBytes(await download)
  const pile = await page.evaluate(async base64 => {
    const png = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' })
    const bitmap = await createImageBitmap(png)
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    bitmap.close()
    // The deposit has dark earth pigment. Restrict this test to the rendered
    // scene, above the burned captions and left of the readout rail.
    const region = ctx.getImageData(0, 0, Math.floor(canvas.width * .75), Math.floor(canvas.height * .7))
    const pixels = region.data
    let minX = region.width, minY = region.height, samples = 0
    for (let y = 0; y < region.height; y++) for (let x = 0; x < region.width; x++) {
      const i = 4 * (y * region.width + x), r = pixels[i]!, g = pixels[i+1]!, b = pixels[i+2]!
      if (r < 25 || r > 125 || r < 1.24*g || g < 1.18*b || r-b < 18) continue
      samples++
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
    }
    return { width: canvas.width, height: canvas.height, minX, minY, samples }
  }, bytes.toString('base64'))
  expect([pile.width, pile.height]).toEqual([1600, 1000])
  expect(pile.samples).toBeGreaterThan(1000)
  expect(pile.minX).toBeGreaterThan(45)
  expect(pile.minY).toBeGreaterThan(35)
})

for (const format of ['GIF', 'Video'] as const) {
  test(`${format} exports labeled frames in the expected container when supported`, async ({ page }) => {
    test.setTimeout(180_000)
    const readbackWarnings: string[] = []
    page.on('console', message => {
      if (/willReadFrequently/.test(message.text())) readbackWarnings.push(message.text())
    })
    await page.route('**/data/derived.json', route => route.fulfill({ json: data }))
    await recordCanvasText(page)
    const replay = await openReplay(page, id)
    const scrub = replay.getByLabel('Replay time', { exact: true })
    const durationS = Number(await scrub.getAttribute('max'))
    const middle = 5
    await scrub.fill(String(middle))
    await replay.getByLabel('Quality', { exact: true }).selectOption('low')
    await replay.getByRole('button', { name: 'Export', exact: true }).click()
    const button = replay.getByRole('button', { name: new RegExp('^' + format) })
    await expect(button).toBeVisible()
    await expect(replay.getByRole('radio', { name: /10\s*(?:s\b|sec)/i })).toBeVisible()
    await expect(replay.getByRole('radio', { name: /whole replay/i })).toBeVisible()
    await replay.getByRole('radio', { name: /3\s*(?:s\b|sec)/i }).check()
    if (format === 'GIF') await replay.getByLabel('GIF width').selectOption('960')
    if (format === 'Video' && await button.isDisabled()) {
      await expect(button).toContainText('unavailable')
      test.info().annotations.push({ type: 'codec', description: 'No video encoder available in this browser' })
      return
    }
    const ready = page.waitForEvent('download', { timeout: 160_000 })
    await button.click()
    const bytes = await downloadBytes(await ready)
    expect(bytes.length).toBeGreaterThan(5000)
    const fps = format === 'GIF' ? 15 : 30
    const plan = planFrames({ durationS }, fps, { t0: middle - 1.5, t1: middle + 1.5 })
    if (format === 'GIF') {
      expect(readbackWarnings).toEqual([])
      expect(bytes.subarray(0, 6).toString()).toBe('GIF89a')
      // Identical images may share a block. Total delay still follows the presentation clock.
      const { frames, width, height } = decodeGif(bytes)
      expect([width, height]).toEqual([960, 600])
      const delays = frames.map(f => f.delayCs)
      expect(delays.reduce((a, b) => a + b, 0)).toBe(Math.round(plan.frames * 100 / fps))
      expect(delays).toContain(6)
      expect(delays).toContain(7)
    } else {
      expect(bytes.subarray(4, 8).toString() === 'ftyp' || bytes.subarray(0, 4).toString('hex') === '1a45dfa3').toBe(true)
      const { ALL_FORMATS, BufferSource, Input } = await import('mediabunny')
      const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS })
      try {
        expect(await input.computeDuration()).toBeCloseTo(plan.frames / fps, 2)
      } finally {
        input.dispose()
      }
    }
    const text = await canvasText(page, 'export')
    expect(text.join(' ')).toContain(RECONSTRUCTION_NOTE + ' ' + NON_AFFILIATION_SHORT)
    expect(text.join(' ')).not.toMatch(/\[[MD~I]\] \((?:measured|derived|modeled|made-up input)\)/)
    expect(text.join(' ')).toContain('DEMO')
    expect(identifyingTexts(text, id)).toEqual([])
  })
}
