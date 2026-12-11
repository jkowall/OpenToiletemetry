import { fileURLToPath } from 'node:url'
import { M } from '../src/contracts/metric-ids.ts'
import { LOOSE_STOOL_LENGTH_TEXT } from '#source/ui-core/replay/describe.ts'
import { PLAYGROUND_SESSION_ID } from '#source/ui-core/replay/playground.ts'
import { RECONSTRUCTION_NOTE } from '../src/contracts/legal.ts'
import { canvasText, clearCanvasText, downloadBytes, expect, identifyingTexts, recordCanvasText, test } from './support.ts'

const fixture = fileURLToPath(new URL('../fixtures/demo/derived.json', import.meta.url))
const inputNote = 'Driven by the made-up inputs on this page, not by your data.'
test.beforeEach(async ({ page }) => {
  await page.route('**/data/derived.json', route => route.fulfill({ path: fixture, contentType: 'application/json' }))
})

for (const width of [360, 1280]) {
  test(`playground fits ${width}px with the HUD and all input groups`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 850 })
    await page.goto('/#/playground')
    await expect(page.getByRole('heading', { name: 'What-if playground' })).toBeVisible()
    await expect(page.getByRole('img', { name: /reconstruction from made-up inputs/i })).toHaveAttribute('data-renderer', '3d')
    const hud = page.getByRole('region', { name: 'Replay HUD' })
    if (width < 650) {
      await expect(hud.locator('details')).not.toHaveAttribute('open')
      await hud.locator('summary').click()
    }
    await expect(hud.getByText('Made-up input', { exact: true }).first()).toBeVisible()
    const panel = page.getByRole('complementary', { name: 'Made-up input controls' })
    for (const tab of ['Bowl','Stool','Stream']) {
      await panel.getByRole('tab', { name: tab }).click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
    if (width === 1280) {
      const start = await panel.evaluate(el => el.parentElement!.getBoundingClientRect().top + window.scrollY)
      for (const offset of [48, 180]) {
        await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), start + offset)
        await expect.poll(async () => (await panel.boundingBox())?.y).toBe(16)
        await expect(panel.getByRole('tab', { name: 'Stream' })).toBeInViewport()
      }
    }
    await page.evaluate(() => window.scrollTo(0,0))
    await page.screenshot({ path: info.outputPath('playground-' + width + '.png') })
  })
}

test('edits preserve the orbit and burn the made-up labels into the exported PNG', async ({ page }) => {
  await recordCanvasText(page)
  await page.addInitScript(() => {
    const contexts = new WeakSet<object>()
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...options: unknown[]) {
      const context = Reflect.apply(get, this, [type, ...options])
      if (type === 'webgl2' && context && !contexts.has(context)) {
        contexts.add(context)
        const root = document.documentElement
        root.dataset.glContexts = String(Number(root.dataset.glContexts ?? 0) + 1)
      }
      return context
    } as typeof get
  })
  await page.goto('/#/playground')
  const canvas = page.getByRole('img', { name: /reconstruction from made-up inputs/i })
  await expect(canvas).toHaveAttribute('data-renderer','3d')
  await expect(page.locator('.disclaimer')).toContainText(inputNote)
  const allocated = await page.locator('html').getAttribute('data-gl-contexts')
  expect(Number(allocated)).toBeGreaterThan(0)
  const hud = page.getByRole('region', { name: 'Replay HUD' })
  const volume = hud.locator('[data-metric="urine.volume"]')
  await expect(volume).toContainText('default input')
  await canvas.press('d')
  const camera = page.getByLabel('Camera preset')
  await expect(camera).toHaveValue('custom')
  const volumeInput = page.getByLabel('Urine volume', { exact: true })
  await expect(volumeInput).toHaveCount(1)
  await expect(volumeInput).toHaveRole('slider')
  await volumeInput.fill('420')
  await expect(volume).toContainText('420 mL')
  await expect(volume).toContainText('Made-up input')
  await expect(volume).not.toContainText('default input')
  await expect(camera).toHaveValue('custom')

  for (const showHud of [true, false]) {
    if (!showHud) {
      await page.getByText('Replay controls', { exact: true }).click()
      await page.getByRole('checkbox', { name: 'HUD' }).uncheck()
      await expect(hud).toHaveCount(0)
    }
    await clearCanvasText(page)
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'PNG, this frame' }).click()
    expect((await downloadBytes(await download)).subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]))
    const text = await canvasText(page, 'export')
    expect(text).toContain('DEMO')
    expect(text.join(' ')).toContain(inputNote)
    expect(text.join(' ')).toContain(RECONSTRUCTION_NOTE)
    expect(text.some(s => /^M\s+measured$/i.test(s))).toBe(false)
    expect(text.some(s => /^I\s+Made-up input$/i.test(s))).toBe(showHud)
    expect(identifyingTexts(text, PLAYGROUND_SESSION_ID)).toEqual([])
    await expect(page.locator('html')).toHaveAttribute('data-gl-contexts', allocated!)
    await page.getByRole('button', { name: 'Export', exact: true }).click()
  }

  await page.getByRole('button', { name: /Float test/ }).click()
  await page.getByRole('tab', { name: 'Stool', exact: true }).click()
  await expect(page.getByLabel('Bristol type')).toHaveValue('1')
  await expect(page.getByLabel('Buoyancy')).toHaveValue('floating')
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeEnabled()
  await expect(camera).toHaveValue('custom')
})

test('the 2D fallback can switch presentation and export without WebGL2', async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...options: unknown[]) {
      return type === 'webgl2' ? null : Reflect.apply(get, this, [type, ...options])
    } as typeof get
  })
  await recordCanvasText(page)
  await page.goto('/#/playground')
  await expect(page.getByRole('img', { name: /reconstruction from made-up inputs/i })).toHaveAttribute('data-renderer','2d')
  await page.getByText('Replay controls', { exact: true }).click()
  const style = page.getByLabel('Presentation', { exact: true })
  await expect(style).toHaveValue('cutaway')
  await style.selectOption('clay')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await clearCanvasText(page)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'PNG, this frame' }).click()
  expect((await downloadBytes(await download)).subarray(1,4).toString('ascii')).toBe('PNG')
  expect((await canvasText(page,'export')).join(' ')).toContain(inputNote)
})

test('playground playback suspends outside the viewport and continues on return', async ({ page }) => {
  await page.goto('/#/playground')
  const deck = page.getByRole('region', { name: 'Session replay', exact: true })
  const canvas = deck.locator('canvas')
  const play = deck.getByRole('button', { name: 'Play', exact: true })
  const pause = deck.getByRole('button', { name: 'Pause', exact: true })
  const time = deck.getByRole('slider', { name: 'Replay time' })
  await expect(time).toBeEnabled()
  await play.click()
  await expect(pause).toBeVisible()
  await page.getByRole('contentinfo').scrollIntoViewIfNeeded()
  await expect(canvas).not.toBeInViewport()
  await expect(play).toBeVisible()
  const stopped = await time.inputValue()
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await time.inputValue()).toBe(stopped)
  await canvas.scrollIntoViewIfNeeded()
  await expect(pause).toBeVisible()
  await expect.poll(async () => Number(await time.inputValue())).toBeGreaterThan(Number(stopped))
})

test('Liquid release labels unavailable dimensions in its HUD and event details', async ({ page }) => {
  await page.goto('/#/playground')
  await page.getByRole('button', { name: /Liquid release/ }).click()
  const replay = page.getByRole('region', { name: 'Session replay' })
  const event = replay.locator('.events li').filter({ has: page.locator('summary .name', { hasText: /^Stool 1\b/ }) })
  await expect(replay.getByLabel('Replay time')).toBeEnabled()
  await event.getByRole('button').click()
  for (const surface of [replay.getByRole('region', { name: 'Replay HUD' }), event]) {
    for (const [label, id] of [['Stool length', M.stoolLength], ['Extrusion speed', M.stoolExtrusionSpeed]] as const) {
      const row = surface.locator('[data-metric="' + id + '"]')
      await expect(row.locator('dt')).toHaveText(label)
      await expect(row.locator('.missing')).toHaveText(LOOSE_STOOL_LENGTH_TEXT)
      await expect(row.locator('.badge')).toHaveCount(0)
    }
  }
  await expect(event.locator('dt').filter({ hasText: /^(?:Pieces|Diameter(?: \(.*\))?)$/ })).toHaveCount(0)
})
