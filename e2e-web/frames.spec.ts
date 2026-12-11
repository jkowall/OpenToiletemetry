import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { build } from 'vite'
import { expect, openReplay, serveStageExamples, test } from './support.ts'
import type { inspectEarthPigment, inspectExportOrigin, inspectFrames, inspectMatterPixels, inspectStageMatrix, inspectStreamOptics, StageSubject } from './frame-fixture.ts'

test.beforeEach(async ({ page }) => {
  const bundle = await build({ configFile: false, logLevel: 'silent', build: {
    write: false, lib: { entry: fileURLToPath(new URL('./frame-fixture.ts', import.meta.url)), formats: ['es'] },
  } })
  const output = (Array.isArray(bundle) ? bundle[0] : bundle)
  if (!output || !('output' in output)) throw new Error('No frame fixture bundle')
  const chunk = output.output.find(c => c.type === 'chunk' && c.isEntry)
  if (!chunk || chunk.type !== 'chunk') throw new Error('Missing frame fixture entry')
  await page.route('**/frame-fixture.js', route => route.fulfill({ contentType: 'text/javascript', body: chunk.code }))
  await page.goto('/#/metrics')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
})

test('renderFrame reproduces every byte on a reused export surface', async ({ page }, info) => {
  const frames = await page.evaluate(async (url: string) => {
    await document.fonts.ready
    const fixture: { inspectFrames: typeof inspectFrames } = await import(url)
    return fixture.inspectFrames()
  }, '/frame-fixture.js')
  for (const frame of frames) {
    await info.attach(frame.name, { body: Buffer.from(frame.image, 'base64'), contentType: 'image/png' })
  }
  expect(frames).toHaveLength(4)
})

test('the exported Hero frame covers the attached cut face and shows the strand below the port', async ({ page }, info) => {
  const frame = await page.evaluate(async (url: string) => {
    await document.fonts.ready
    const fixture: { inspectExportOrigin: typeof inspectExportOrigin } = await import(url)
    return fixture.inspectExportOrigin()
  }, '/frame-fixture.js')
  await info.attach('attached extrusion in the Hero export', { body: Buffer.from(frame.image, 'base64'), contentType: 'image/png' })
  expect(frame.mouthMatches).toBeGreaterThanOrEqual(7)
  // The visual round made the seat aperture a soft, faint ellipse (alpha .15, pinned in
  // web/stage/matter.test.ts), so the mouth is no longer dark. What must hold is that no
  // stool colour shows there: the pixel stays neutral, as in the frame without the body.
  expect(frame.mouthSpread).toBeLessThan(30)
  expect(frame.strandPixels).toBeGreaterThan(frame.diameterPixels ** 2 / 3)
})

const subjects = {
  'attached Bristol 2 at 35 percent of passage': 'bristol2-extrusion',
  urine: 'urine', bristol4: 'bristol4', bristol6: 'bristol6', bristol7: 'bristol7',
  'settled Bristol 4': 'SE-b21086de-1749-072a-b22c-45c5778d540c',
  'sinking Bristol 2 stack': 'SE-08ebde3a-d63d-a23e-eb1d-cb4bdadf8e2d',
  'floating Bristol 4 stack': 'SE-e70bd75a-6072-d718-c164-9455861bac92',
  'sinking Bristol 3 stack': 'SE-2cad6bce-4fa1-89d9-50a8-3a6a424b0c47',
  'floating Bristol 3 stack': 'SE-4c73cfdb-5caf-4620-9881-d5505de40d86',
  'sinking Bristol 5': 'SE-ebe92487-88fc-0d3a-f82f-a70f23a379d2',
  'floating Bristol 5': 'SE-332b4a29-6a18-12e4-5585-76d0885bd346',
  'floating Bristol 2': 'SE-46c980d7-518e-598c-6c0f-19fbc34e5d4d',
  pellets: 'SE-1b0a5df5-31ef-112f-8b26-5077372aef13',
  'mixed buoyancy and void': 'SE-62ef3061-b846-f263-8acc-1d1dcf5c6e08',
  'seated void and stool': 'SE-060543bf-7cd2-0638-b33b-a177a3c5e53f',
} as const satisfies Record<string, StageSubject>

test('Hero resolves the Bristol 2 flank and keeps its pixels dark and earthy at 1x', async ({ page }) => {
  const pixels = await page.evaluate(async (url: string) => {
    const fixture: { inspectEarthPigment: typeof inspectEarthPigment } = await import(url)
    return fixture.inspectEarthPigment()
  }, '/frame-fixture.js')
  expect(pixels.count).toBeGreaterThan(100)
  expect(pixels.maxLightness).toBeLessThan(.42)
  expect(pixels.minHue).toBeGreaterThanOrEqual(20)
  expect(pixels.maxHue).toBeLessThanOrEqual(35)
  expect(pixels.diameter).toBeGreaterThan(10)
  expect(pixels.flankDisplacement).toBeGreaterThanOrEqual(2)
})

for (const [name, subject] of Object.entries(subjects)) {
  test(`the ${name} stage reproduces its frame after moving through all presets and cuts`, async ({ page }, info) => {
    const sheet = await page.evaluate(async ({ url, subject }: { url: string; subject: StageSubject }) => {
      await document.fonts.ready
      const fixture: { inspectStageMatrix: typeof inspectStageMatrix } = await import(url)
      return fixture.inspectStageMatrix(subject)
    }, { url: '/frame-fixture.js', subject })
    const path = info.outputPath(subject + '-presets-and-cuts.png')
    await writeFile(path, Buffer.from(sheet, 'base64'))
    await info.attach(subject + ' · Hero, Section, Top, Low, Trap · whole and cut', { path, contentType: 'image/png' })
  })
}

test('the seat-plane jet has a straw tint against porcelain in both postures', async ({ page }) => {
  const optics = await page.evaluate(async (url: string) => {
    const fixture: { inspectStreamOptics: typeof inspectStreamOptics } = await import(url)
    return fixture.inspectStreamOptics()
  }, '/frame-fixture.js')
  for (const sample of optics.straw) {
    expect(sample.count, sample.surface).toBeGreaterThan(2)
    expect(sample.warmth, sample.surface).toBeGreaterThan(15)
  }
})

test('Top has no matter pixels in the removed half and demo voids have visible jets and finite tails', async ({ page }) => {
  test.setTimeout(180_000)
  const checked = await page.evaluate(async (url: string) => {
    const fixture: { inspectMatterPixels: typeof inspectMatterPixels } = await import(url)
    return fixture.inspectMatterPixels(await (await fetch('./data/derived.json')).json())
  }, '/frame-fixture.js')
  expect(checked.voids).toBeGreaterThan(0)
  expect(checked.pauses).toBeGreaterThan(0)
  expect(checked.emitterCloseups).toBeLessThan(checked.voids)
})

test('the floating Bristol 2 solids have visible water between their ends at the Top intake', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await serveStageExamples(page)
  // beforeEach has loaded the app already; leave it so the session route fetches the data again
  await page.goto('about:blank')
  const replay = await openReplay(page, subjects['floating Bristol 2'])
  await replay.getByText('Replay controls', { exact: true }).click()
  await replay.getByLabel('Quality', { exact: true }).selectOption('high')
  await replay.getByLabel('Camera preset').selectOption('top')
  await replay.getByRole('slider', { name: 'Replay time' }).fill('52.12')
  const screenshot = await replay.locator('canvas').screenshot()
  const areas = await page.evaluate(async (encoded: string) => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const left = Math.floor(.43 * bitmap.width), top = Math.floor(.42 * bitmap.height)
    const width = Math.round(.15 * bitmap.width), height = Math.round(.25 * bitmap.height)
    const sampled = new OffscreenCanvas(width, height).getContext('2d')!
    sampled.drawImage(bitmap, -left, -top)
    bitmap.close()
    const pixels = sampled.getImageData(0, 0, width, height).data
    const matter = new Uint8Array(width * height)
    for (let i = 0; i < matter.length; i++) {
      const r = pixels[4*i]!, g = pixels[4*i+1]!, b = pixels[4*i+2]!
      matter[i] = Number(r > 24 && r < 125 && r - g > 6 && g - b > 2)
    }
    // Use eight-connected regions: even a diagonal one-pixel bridge can
    // turn the previous end, seen deep in the inlet, into a lateral spur.
    const sizes: number[] = []
    for (let i = 0; i < matter.length; i++) {
      if (!matter[i]) continue
      const queue = [i]
      matter[i] = 0
      for (let j = 0; j < queue.length; j++) {
        const p = queue[j]!, x = p % width, y = Math.floor(p / width)
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (x+dx < 0 || x+dx >= width || y+dy < 0 || y+dy >= height) continue
          const next = p + dx + dy * width
          if (matter[next]) { matter[next] = 0; queue.push(next) }
        }
      }
      if (queue.length >= 4) sizes.push(queue.length)
    }
    return sizes.sort((a,b) => b-a)
  }, screenshot.toString('base64'))
  expect(areas).toHaveLength(2)
  expect(areas[0]!).toBeGreaterThan(100)
  expect(areas[1]!).toBeLessThan(.15 * areas[0]!)
})
