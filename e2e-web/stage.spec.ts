import type { Page } from '@playwright/test'
import { Matrix4, Mesh, Vector3 } from 'three'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { createKinematicSolver } from '../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createCeramics } from '../web/stage/porcelain.ts'
import { trapPassage } from '../web/stage/passage.ts'
import { narrativeScript } from '../web/lib/narrative.ts'
import { bowlProfile } from '../web/stage/profile.ts'
import { STAGE_EXAMPLES } from '../web/stage/stage-examples.ts'
import { demoDerivedJson, expect, expectDrawn, openReplay, pickSessions, serveStageExamples, snapshot, test } from './support.ts'

const ids = pickSessions()

// Read the actual two camera uniforms sent to WebGL. A pixel bounding box
// would lose the very portion of the fixture that has left the viewport.
type ProjectionProbe = Window & { cameraMatrices?: Record<string, number[]> }
function observeProjection(page: Page) {
  return page.addInitScript(() => {
    const probe = window as ProjectionProbe
    probe.cameraMatrices = {}
    const gl = WebGL2RenderingContext.prototype
    const lookup = gl.getUniformLocation, upload = gl.uniformMatrix4fv
    const names = new WeakMap<WebGLUniformLocation, string>()
    gl.getUniformLocation = function(program, name) {
      const loc = lookup.call(this, program, name)
      if (loc && (name === 'projectionMatrix' || name === 'viewMatrix')) names.set(loc, name)
      return loc
    }
    gl.uniformMatrix4fv = function(loc, transpose, values, ...offsets) {
      const name = loc && names.get(loc)
      if (name) probe.cameraMatrices![name] = Array.from(values).slice(offsets[0] ?? 0, (offsets[0] ?? 0) + 16)
      upload.call(this, loc, transpose, values, ...offsets)
    }
  })
}

async function projectedCeramics(page: Page, id: string, parts?: string[]) {
  const matrices = await page.evaluate(() => (window as ProjectionProbe).cameraMatrices!)
  expect(matrices.projectionMatrix).toHaveLength(16)
  expect(matrices.viewMatrix).toHaveLength(16)
  const projection = new Matrix4().fromArray(matrices.projectionMatrix!).multiply(new Matrix4().fromArray(matrices.viewMatrix!))
  const demo = demoDerivedJson() as unknown as DerivedDataset
  const dataset = demo.sessions.some(s => s.id === id) ? demo : STAGE_EXAMPLES
  const compiled = compileForDataset(dataset.sessions.find(s => s.id === id)!, dataset)
  if (!compiled.ok) throw new Error(compiled.error)
  const solver = createKinematicSolver(), china = createCeramics()
  solver.reset(compiled.script)
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity
  try {
    china.update(solver.geometry, bowlProfile(solver.geometry), 1, 96)
    const p = new Vector3()
    for (const part of china.group.children) {
      if (!part.visible || (parts && !parts.includes(part.name))) continue
      const xyz = (part as Mesh).geometry.getAttribute('position')
      for (let i = 0; i < xyz.count; i++) {
        p.fromBufferAttribute(xyz, i).applyMatrix4(part.matrixWorld).applyMatrix4(projection)
        left = Math.min(left, p.x); right = Math.max(right, p.x)
        bottom = Math.min(bottom, p.y); top = Math.max(top, p.y)
      }
    }
    return { left, right, bottom, top }
  } finally { china.dispose() }
}

test('a 300 px orbit fits the fixture and wheel input dollies into that view', async ({ page }, info) => {
  const id = 'SE-060543bf-7cd2-0638-b33b-a177a3c5e53f'
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await observeProjection(page)
  await serveStageExamples(page)
  const replay = await openReplay(page, id)
  const preset = replay.getByLabel('Camera preset'), canvas = replay.locator('canvas')
  for (const dx of [300, -300]) {
    await preset.selectOption('hero')
    const frame = (await canvas.boundingBox())!
    const x = frame.x + frame.width / 2, y = frame.y + frame.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + 80, { steps: 8 })
    await page.mouse.up()
    await expect(preset).toHaveValue('custom')
    await snapshot(page)
    const fitted = await projectedCeramics(page, id)
    expect(Math.max(-fitted.left, fitted.right, -fitted.bottom, fitted.top)).toBeLessThan(.914)
    await page.mouse.wheel(0, -230)
    await snapshot(page)
    const close = await projectedCeramics(page, id)
    expect(close.right - close.left).toBeGreaterThan(1.2 * (fitted.right - fitted.left))
    await info.attach('orbit ' + dx, { body: await canvas.screenshot(), contentType: 'image/png' })
  }
})

test('fifteen inward wheel ticks from Hero enlarge the projected bowl', async ({ page }) => {
  await observeProjection(page)
  const replay = await openReplay(page, ids.combined)
  const canvas = replay.locator('canvas')
  await canvas.click()
  const before = await projectedCeramics(page, ids.combined, ['Bowl'])
  for (let tick = 0; tick < 15; tick++) await page.mouse.wheel(0, -200)
  await expect(replay.getByLabel('Camera preset')).toHaveValue('custom')
  await expect.poll(async () => {
    const after = await projectedCeramics(page, ids.combined, ['Bowl'])
    return (after.right - after.left) / (before.right - before.left)
  }).toBeGreaterThan(1.6)
})

test('Bristol 5 preserves clear water around the sump in Section and Top', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await observeProjection(page)
  const id = 'SE-332b4a29-6a18-12e4-5585-76d0885bd346'
  const dataset: DerivedDataset = STAGE_EXAMPLES
  const session = dataset.sessions.find(s => s.id === id)!
  const compiled = compileForDataset(session, dataset)
  if (!compiled.ok) throw new Error(compiled.error)
  await serveStageExamples(page)
  const replay = await openReplay(page, id)
  const scrub = replay.getByRole('slider', { name: 'Replay time' })
  const camera = replay.getByLabel('Camera preset')
  const events = narrativeScript(compiled.script, session).events.filter(e => e.kind === 'stool')
  const solver = createKinematicSolver()
  solver.reset(compiled.script)
  const passage = trapPassage(bowlProfile(solver.geometry)[0]!)
  const seal = passage.rings.slice(8, 24).map(r => new Vector3(r.x, r.y, 0))
  const surface = [-6,-2,2,6].flatMap(x => [-5,2,5].map(z => new Vector3(x,.1,z)))
  for (const [preset, points] of [['section', seal], ['top', surface]] as const) {
    await camera.selectOption(preset)
    const sample = async (time: number) => {
      await scrub.fill(time.toFixed(2))
      await snapshot(page)
      const matrices = await page.evaluate(() => (window as ProjectionProbe).cameraMatrices!)
      const projection = new Matrix4().fromArray(matrices.projectionMatrix!).multiply(new Matrix4().fromArray(matrices.viewMatrix!))
      const positions = points.map(v => v.clone().applyMatrix4(projection).toArray())
      return replay.locator('canvas').evaluate((el: HTMLCanvasElement, positions) => {
        const ctx = el.getContext('2d')!
        const rgb: number[][] = [[],[],[]]
        for (const [x,y] of positions) {
          const patch = ctx.getImageData(Math.round((1+x!)*el.width/2)-1,Math.round((1-y!)*el.height/2)-1,3,3).data
          for (let i = 0; i < patch.length; i+=4) {
            if (patch[i]! < 120 || patch[i+1]! < 100) continue // exclude opaque pieces
            for (let c = 0; c < 3; c++) rgb[c]!.push(patch[i+c]!)
          }
        }
        return rgb.map(channel => channel.sort((a,b)=>a-b)[Math.floor(channel.length/2)])
      }, positions)
    }
    const clear = await sample(events[0]!.t0 - .15)
    const after = await sample(events.at(-1)!.t1 + .4)
    for (let c=0;c<3;c++) expect(Math.abs(after[c]! - clear[c]!), preset).toBeLessThan(25)
  }
})

test('the configured SwiftShader browser starts automatic quality at low', async ({ page }) => {
  const replay = await openReplay(page, ids.urine)
  await replay.getByText('Replay controls', { exact: true }).click()
  const quality = replay.getByLabel('Quality', { exact: true })
  await expect(quality).toHaveValue('auto')
  await expect(quality.locator('option:checked')).toHaveText('Auto (low)')
})

test('seeking back to the same tick restores every 3D scene pixel', async ({ page }) => {
  const replay = await openReplay(page, ids.combined)
  await replay.getByText('Replay controls', { exact: true }).click()
  await replay.getByLabel('Quality', { exact: true }).selectOption('low')
  const scrub = replay.getByRole('slider', { name: 'Replay time' })
  const duration = Number(await scrub.getAttribute('max'))
  const t = (duration * .35).toFixed(2)
  await scrub.fill(t)
  const a = await snapshot(page)
  expectDrawn(a, 'first 3D frame')
  const pixels = () => replay.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'))
  const held = await pixels()
  await scrub.fill((duration * .83).toFixed(2))
  expect((await snapshot(page)).hash).not.toEqual(a.hash)
  await scrub.fill(t)
  expect((await snapshot(page)).hash).toEqual(a.hash)
  expect(await pixels() === held, 'all bytes of the same rendered image').toBe(true)
})

test('keyboard transport seeks and plays from the stage and scrubber', async ({ page }) => {
  const replay = await openReplay(page, ids.urine)
  const canvas = replay.locator('canvas')
  const scrub = replay.getByRole('slider', { name: 'Replay time' })
  await expect(replay.getByRole('button', { name: 'Play', exact: true })).toBeEnabled()
  await canvas.focus()
  await page.keyboard.press('Home')
  await expect(scrub).toHaveValue('0')
  await page.keyboard.press('ArrowRight')
  await expect(scrub).toHaveValue('1')
  await scrub.focus()
  await page.keyboard.press('Space')
  await expect(replay.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(1)
  await scrub.press('ArrowRight')
  await expect(replay.locator('button.play')).toHaveAccessibleName('Pause')
  await scrub.fill('4')
  await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(4)
  await expect(replay.locator('button.play')).toHaveAccessibleName('Pause')
  await page.keyboard.press('Space')
  await expect(replay.getByRole('button', { name: 'Play', exact: true })).toBeVisible()
})
test('wheel and orbit preserve a recoverable preset in the running stage', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const replay = await openReplay(page, ids.combined)
  const preset = replay.getByLabel('Camera preset')
  const canvas = replay.locator('canvas')
  await preset.selectOption('trap')
  const original = await snapshot(page)
  await canvas.click()
  await page.mouse.wheel(0, -200)
  await expect(preset).toHaveValue('custom')
  expect((await snapshot(page)).hash).not.toEqual(original.hash)
  await canvas.press('d')
  await info.attach('orbit after wheel zoom', { body: await canvas.screenshot(), contentType: 'image/png' })
  await canvas.press('r')
  await expect(preset).toHaveValue('trap')
  expect((await snapshot(page)).hash).toEqual(original.hash)
  await canvas.press('-')
  await canvas.dblclick()
  await expect(preset).toHaveValue('trap')
  expect((await snapshot(page)).hash).toEqual(original.hash)
})

test('camera, cutaway and restored WebGL context redraw a paused scene', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const ctx = Reflect.apply(original, this, args)
      if (args[0] === 'webgl2' && ctx) {
        const w = window as Window & { stageLoss?: WEBGL_lose_context | null }
        w.stageLoss = (ctx as WebGL2RenderingContext).getExtension('WEBGL_lose_context')
      }
      return ctx
    } as typeof original
  })
  const replay = await openReplay(page, ids.urine)
  const start = await snapshot(page)
  await replay.getByLabel('Camera preset').selectOption('top')
  const top = await snapshot(page)
  expect(top.hash).not.toBe(start.hash)
  await replay.getByLabel('Camera preset').selectOption('hero')
  await replay.getByText('Replay controls', { exact: true }).click()
  const cutaway = replay.getByLabel('Cutaway', { exact: true })
  await expect(cutaway).toHaveCount(1)
  await expect(cutaway).toHaveRole('slider')
  await cutaway.fill('1')
  expect((await snapshot(page)).hash).toBe(start.hash)
  // An explicit control change must update even a completely offscreen canvas.
  await page.locator('footer').last().scrollIntoViewIfNeeded()
  await cutaway.evaluate((el: HTMLInputElement) => {
    el.value = '0'
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const whole = await snapshot(page)
  expect(whole.hash).not.toBe(start.hash)
  await replay.locator('canvas').scrollIntoViewIfNeeded()
  const loss = await page.evaluate(() => {
    const ext = (window as Window & { stageLoss?: WEBGL_lose_context }).stageLoss
    if (ext) ext.loseContext()
    return !!ext
  })
  expect(loss).toBe(true)
  await expect(replay.getByText(/graphics context was lost/i)).toBeVisible()
  await page.evaluate(() => (window as Window & { stageLoss?: WEBGL_lose_context }).stageLoss?.restoreContext())
  await expect(replay.getByText(/graphics context was lost/i)).toHaveCount(0)
  expect((await snapshot(page)).hash).toEqual(whole.hash)
})

test('a browser without WebGL2 displays the usable 2D cutaway and notice', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      return args[0] === 'webgl2' ? null : Reflect.apply(original, this, args)
    } as typeof original
  })
  await page.goto('/#/')
  const preview = page.getByRole('region', { name: 'Replay preview' })
  await expect(preview.locator('canvas')).toHaveAttribute('data-renderer', '2d')
  await expect(preview.getByText(/WebGL2 is unavailable.*2D cutaway/i)).toBeVisible()
  expectDrawn(await snapshot(page, 'canvas[data-renderer="2d"]'), 'overview fallback frame')
  const replay = await openReplay(page, ids.combined, '2d')
  await expect(replay.getByText(/WebGL2 is unavailable.*2D cutaway/i)).toBeVisible()
  expectDrawn(await snapshot(page), 'fallback frame')
  const scrub = replay.getByRole('slider', { name: 'Replay time' })
  await scrub.fill('1')
  await expect(scrub).toHaveValue('1')
})

test('the trace has one tab stop and follows modeled time across lanes', async ({ page }) => {
  const replay = await openReplay(page, ids.combined)
  const toolbar = replay.getByRole('toolbar', { name: 'Jump to replay event' })
  const buttons = toolbar.getByRole('button')
  const order = await buttons.evaluateAll(nodes => nodes.map(node => ({
    id: Number(node.getAttribute('data-event')),
    time: node.getAttribute('aria-label')!.split(' at ').pop()!,
  })))
  // The displayed minute:second clocks have subsecond precision.
  const seconds = (clock: string) => clock.split(':').reduce((v, part) => 60 * v + Number(part), 0)
  order.sort((a, b) => seconds(a.time) - seconds(b.time) || a.id - b.id)
  const active = toolbar.locator('[tabindex="0"]')
  await expect(active).toHaveCount(1)
  await active.focus()
  for (const [i, item] of order.entries()) {
    await expect(active).toHaveAttribute('data-event', String(item.id))
    await expect(active).toBeFocused()
    if (i < order.length - 1) await page.keyboard.press('ArrowRight')
  }
  await page.keyboard.press('Home')
  await expect(active).toHaveAttribute('data-event', String(order[0]!.id))
  await page.keyboard.press('ArrowLeft')
  await expect(active).toHaveAttribute('data-event', String(order.at(-1)!.id))
})

test('visibility restores only playback that hiding the tab interrupted', async ({ page }) => {
  const replay = await openReplay(page, ids.urine)
  const visibility = (hidden: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  const play = replay.getByRole('button', { name: 'Play', exact: true })
  const pause = replay.getByRole('button', { name: 'Pause', exact: true })
  const sessionClock = replay.locator('.read-clock > b').last()
  await expect(sessionClock).toHaveText(/\d+:\d{2}/)
  await expect(sessionClock.locator('.badge')).toHaveAttribute('data-kind', 'modeled')
  await play.click()
  await visibility(true)
  await expect(play).toBeVisible()
  await visibility(false)
  await expect(pause).toBeVisible()
  // A transport command while suspended also cancels the pending resume.
  await visibility(true)
  await play.dispatchEvent('click')
  await visibility(false)
  await expect(play).toBeVisible()
  await play.click()
  await pause.click()
  await visibility(true)
  await visibility(false)
  await expect(play).toBeVisible()
})

for (const [width, height, fullscreen] of [[1280, 800, false], [1440, 900, false],
  [390, 844, false], [390, 844, true]] as const) {
  test(`each camera preset fits its ${fullscreen ? 'fullscreen' : 'inline'} viewport at ${width}x${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await observeProjection(page)
    const replay = await openReplay(page, ids.combined)
    if (width >= 1280) {
      expect(await page.evaluate(() => scrollY)).toBe(0)
      await expect(replay.locator('button.play')).toBeInViewport({ ratio: 1 })
      await expect(replay.getByRole('slider', { name: 'Replay time' })).toBeInViewport({ ratio: 1 })
    }
    if (fullscreen) {
      await replay.getByRole('button', { name: 'Fullscreen', exact: true }).click()
      const disclaimer = replay.locator('.full-disclaimer')
      await expect(disclaimer).toBeInViewport({ ratio: 1 })
      expect(await disclaimer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    const camera = replay.getByLabel('Camera preset')
    const canvas = replay.locator('canvas')
    for (const preset of ['hero', 'section', 'top', 'low', 'trap']) {
      await camera.selectOption(preset)
      if (fullscreen && preset === 'trap') {
        await replay.getByText('Session readouts', { exact: true }).click()
        await expect(replay.locator('.hud details')).toHaveAttribute('open', '')
      }
      await canvas.scrollIntoViewIfNeeded()
      const frame = await canvas.boundingBox()
      const transport = await replay.getByRole('group', { name: 'Playback', exact: true }).boundingBox()
      expect(frame!.width).toBeGreaterThan(240)
      expect(frame!.y + frame!.height).toBeLessThanOrEqual(transport!.y + 1)
      const fit = await canvas.evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d')!
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
        let left = canvas.width, right = 0, top = canvas.height, bottom = 0
        for (let y = 0; y < canvas.height; y += 2) for (let x = 0; x < canvas.width; x += 2) {
          const i = 4 * (canvas.width * y + x)
          if (data[i]! < 165 || data[i+1]! < 160 || data[i+2]! < 140) continue
          left = Math.min(left, x); right = Math.max(right, x)
          top = Math.min(top, y); bottom = Math.max(bottom, y)
        }
        const c = canvas.getBoundingClientRect(), sx = c.width / canvas.width, sy = c.height / canvas.height
        const bounds = { left: c.left + sx * left, right: c.left + sx * right,
          top: c.top + sy * top, bottom: c.top + sy * bottom }
        const overlaps = [...canvas.closest('.visual')!.querySelectorAll('.stage-actions,.status-strip,.captions,.hud')].filter(el => {
          const chrome = el.getBoundingClientRect()
          return Math.min(bounds.right, chrome.right) > Math.max(bounds.left, chrome.left)
            && Math.min(bounds.bottom, chrome.bottom) > Math.max(bounds.top, chrome.top)
        }).map(el => el.className)
        return { pixels: right > left && bottom > top, overlaps, silhouetteAspect: (right - left) / (bottom - top) }
      })
      expect(fit.pixels).toBe(true)
      expect(fit.overlaps, preset + ' overlaps replay chrome').toEqual([])
      if (preset === 'top') expect(fit.silhouetteAspect, 'complete plan with cistern above the bowl').toBeLessThan(.9)
      if (preset === 'trap') {
        await snapshot(page)
        const rim = await projectedCeramics(page, ids.combined, ['Rim', 'Seat'])
        expect(rim.bottom, 'all rim and underside pixels above the viewport').toBeGreaterThan(1)
      }
      await expect(canvas).toBeInViewport({ ratio: .98 })
      await info.attach(`${preset}-${width}x${height}`, {
        body: await page.screenshot(), contentType: 'image/png',
      })
    }
  })
}
