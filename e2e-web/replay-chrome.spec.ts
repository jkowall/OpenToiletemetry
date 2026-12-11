import type { DerivedDataset, DerivedSession } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { activeCaptions, narrativeScript } from '../web/lib/narrative.ts'
import { STAGE_EXAMPLES } from '../web/stage/stage-examples.ts'
import { demoDerivedJson, expect, openReplay, pickSessions, serveStageExamples, test } from './support.ts'

for (const playground of [false, true]) {
  test(`390px ${playground ? 'playground' : 'session'} keeps transport before collapsed readouts and captions off the canvas`, async ({ page }) => {
    await page.setViewportSize({ width:390, height:844 })
    if (playground) await page.goto('/#/playground')
    else await openReplay(page, pickSessions().combined)
    const deck = page.getByRole('region', { name:'Session replay', exact:true })
    const canvas = deck.getByRole('img', { name:/modeled/i })
    await expect(canvas).toHaveAttribute('data-renderer', '3d')
    await expect(deck.getByLabel('Replay time')).toBeEnabled()
    const hud = deck.getByRole('region', { name:'Replay HUD' })
    await expect(hud.locator('details')).not.toHaveAttribute('open')
    await expect(deck.locator('.status-strip .context')).toBeHidden()
    await expect(deck.getByTitle('Synthetic demo data')).toBeVisible()
    const quality = deck.getByRole('combobox', { name:'Quality', exact:true })
    await expect(quality.locator('option:checked')).toHaveText('Auto')
    const camera = deck.getByRole('combobox', { name:'Camera preset', exact:true })
    expect((await camera.boundingBox())!.width).toBeLessThanOrEqual(44)
    await camera.selectOption('top')
    await expect(camera).toHaveValue('top')

    // Jump through the normal transport to a known caption interval.
    const firstCaption = deck.locator('.events summary').filter({ has:page.locator('.caption') }).first()
    await firstCaption.click()
    const caption = deck.locator('.captions')
    await expect(caption).toBeVisible()
    const [stage, text, transport, details] = await Promise.all([
      canvas.boundingBox(), caption.boundingBox(), deck.getByRole('group', { name:'Playback', exact:true }).boundingBox(), hud.boundingBox(),
    ])
    expect(text!.y).toBeGreaterThanOrEqual(stage!.y + stage!.height - 1)
    expect(transport!.y).toBeLessThanOrEqual(text!.y + text!.height + 2)
    expect(details!.y).toBeGreaterThanOrEqual(transport!.y + transport!.height - 1)
    await hud.locator('summary').click()
    await expect(hud.locator('.fact').first()).toBeVisible()
    await deck.getByText('Replay controls', { exact:true }).click()
    for (const name of ['Quality', 'Cutaway', 'Sound', 'HUD']) await expect(deck.getByLabel(name, { exact:true })).toBeVisible()
    await expect(deck.getByRole('combobox', { name:'Presentation', exact:true })).toHaveCount(playground ? 1 : 0)
  })
}

test('stage chrome hides on idle playback and returns for pointer and keyboard input', async ({ page }) => {
  const deck = await openReplay(page, pickSessions().combined)
  await deck.getByLabel('Replay time').fill('0')
  await deck.getByRole('button', { name:'Play', exact:true }).click()
  const tools = deck.locator('.stage-tools')
  await expect(tools).toHaveCSS('opacity','0')
  const full = deck.getByRole('button', {name:'Fullscreen',exact:true})
  await full.scrollIntoViewIfNeeded()
  await expect(full).toHaveCSS('opacity','1')
  expect(await full.evaluate(el => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.x + r.width / 2,r.y + r.height / 2))
  })).toBe(true)
  const stamp = deck.getByTitle('Synthetic demo data')
  expect(await stamp.evaluate(el => {
    for (let p: Element | null = el; p; p = p.parentElement) if (Number(getComputedStyle(p).opacity) < 1) return false
    return true
  })).toBe(true)
  await deck.locator('canvas').dispatchEvent('pointermove')
  await expect(tools).toHaveCSS('opacity','1')
  await deck.getByRole('combobox', { name:'Camera preset' }).focus()
  await expect(tools).toHaveCSS('opacity','1')
})

test('pellet replay captions and visible HUD rows agree during all three measured phases', async ({ page }) => {
  // A frozen stage example (web/stage/stage-examples.ts), so a regenerated demo keeps it.
  const example = STAGE_EXAMPLES.sessions.find(s => s.stool?.bristol === 1 && s.stool.activeEvacuationS === 377)
  if (!example) throw new Error('The stage examples need the 377-second pellet evacuation.')
  await serveStageExamples(page)
  const deck = await openReplay(page, example.id)
  const scrub = deck.getByLabel('Replay time')
  for (const [label, metric] of [
    ['Time to first movement', M.stoolTimeToFirst], ['Passing stool', M.stoolActiveEvacuationTime], ['Wrap-up', M.stoolWrapUpTime],
  ] as const) {
    const text = new RegExp('^' + label + ' ')
    const item = deck.locator('.events li').filter({ has:page.locator('.caption').filter({ hasText:text }) })
    await item.getByRole('button').click()
    await scrub.fill((Number(await scrub.inputValue()) + 0.25).toFixed(2))
    const caption = deck.locator('.captions .caption').filter({ hasText:text })
    const row = deck.getByRole('region', { name:'Replay HUD' }).locator('[data-metric="' + metric + '"]')
    await expect(caption.locator('.badge')).toHaveAttribute('data-kind','measured')
    await expect(row.locator('.badge')).toHaveAttribute('data-kind','measured')
    const duration = await caption.innerText()
    const minutes = Number(duration.match(/([\d.]+) min/)?.[1] ?? 0)
    const seconds = Number(duration.match(/([\d.]+) s\b/)?.[1] ?? 0)
    await expect(row.locator('.value')).toHaveText((minutes * 60 + seconds) + ' s')
  }
})

test('one disclosure per event seeks, describes the canvas, and marks the current row', async ({ page }) => {
  // A pee-only demo void with its own measured duration caption and a separate replay
  // interval after it. (The previous fixture, a combined visit with a measured volume and a
  // gap before the stool, has no counterpart on the real account: F1.)
  const data = demoDerivedJson() as unknown as DerivedDataset
  let duration = ''
  const session = data.sessions.find(s => {
    if (s.hasStool || s.voids.length !== 1 || !s.voids[0]!.flowAvailable) return false
    const compiled = compileForDataset(s, data)
    if (!compiled.ok) return false
    const captions = narrativeScript(compiled.script, s).events.flatMap(e => e.kind === 'caption' ? [e.text] : [])
    const urination = captions.filter(t => /^Urination \d/.test(t))
    if (urination.length !== 1 || captions.filter(t => t.startsWith('Interval before flush ')).length !== 1) return false
    duration = urination[0]!.match(/^Urination (.+?) \(/)![1]!
    return true
  })!
  const deck = await openReplay(page, session.id)
  const events = deck.getByRole('region', { name:'What you are seeing' })
  await expect(events.getByRole('heading', { name:'What you are seeing',level:2 })).toBeVisible()
  const row = events.locator('li').filter({ has: page.locator('summary', { hasText: /Urination\b/ }) })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText(duration)
  await expect(events.locator('li').filter({ has: page.locator('summary', { hasText: 'Interval before flush' }) })).toHaveCount(1)
  await expect(events.locator('summary', { hasText: 'Wrap-up' })).toHaveCount(0)
  const jump = row.getByRole('button')
  await expect(jump).toHaveCount(1)
  await expect(jump).toHaveAttribute('aria-expanded','false')
  await jump.focus()
  await page.keyboard.press('Enter')
  await expect(jump).toHaveAttribute('aria-expanded','true')
  await expect(row).toHaveAttribute('aria-current','true')
  await expect(row.getByText('Now', { exact:true })).toBeVisible()
  await expect(deck.locator('canvas')).toHaveAccessibleDescription(/Now: .*Event starts at .*modeled replay clock/)
  await expect(events.locator('li[aria-current=true]')).toHaveCount(1)
  await expect(events.locator('summary .name').filter({hasText:/^Caption$/})).toHaveCount(0)
  await page.keyboard.press('Space')
  await expect(jump).toHaveAttribute('aria-expanded','false')
})

test('the compact trace is decorative and the transcript exposes individual jumps', async ({ page }) => {
  await page.goto('/#/')
  await page.getByRole('button', {name:'Explore replay'}).click()
  const deck = page.getByRole('region', {name:'Session replay',exact:true})
  await expect(deck.getByLabel('Replay time')).toBeEnabled()
  await expect(deck.locator('.trace')).toHaveAttribute('aria-hidden','true')
  await expect(deck.getByRole('toolbar', {name:'Jump to replay event'})).toHaveCount(0)
  await deck.getByText('Event transcript', {exact:true}).click()
  await expect(deck.getByRole('heading', {name:'What you are seeing',level:3})).toBeVisible()
  await expect(deck.locator('.events li').first().getByRole('button')).toBeVisible()
})

test('trace buttons have disjoint finger-sized hit targets on a narrow stage', async ({ page }) => {
  await page.setViewportSize({width:390, height:844})
  const deck = await openReplay(page,pickSessions().combined)
  const buttons = deck.getByRole('toolbar', {name:'Jump to replay event'}).getByRole('button')
  await expect(buttons.first()).toBeVisible()
  const boxes = await buttons.evaluateAll(nodes => nodes.map(node => {
    const {left,right,top,bottom,width,height} = node.getBoundingClientRect()
    return {left,right,top,bottom,width,height}
  }))
  for (const [i,box] of boxes.entries()) {
    expect(box.width).toBeGreaterThanOrEqual(23.98)
    expect(box.height).toBeGreaterThanOrEqual(24)
    for (const next of boxes.slice(i + 1)) {
      expect(Math.min(next.right,box.right) - Math.max(next.left,box.left) <= .02 ||
        Math.min(next.bottom,box.bottom) <= Math.max(next.top,box.top)).toBe(true)
    }
  }
  const cluster = deck.getByRole('button', {name:/Choose nearby paper events/}).first()
  await cluster.click()
  const chooser = deck.getByRole('dialog', {name:'Nearby replay events'})
  const second = chooser.getByRole('button', {name:/Toilet paper 2 of/})
  await second.click()
  await expect(chooser).toHaveCount(0)
  await expect(deck.locator('canvas')).toHaveAccessibleDescription(/Now: Toilet paper 2 of/)
})

test('a closed bowl opens fully for Trap and restores the full slider range on Hero', async ({ page }) => {
  const deck = await openReplay(page,pickSessions().urine)
  await deck.getByText('Replay controls', {exact:true}).click()
  const cut = deck.getByLabel('Cutaway', {exact:true})
  await cut.fill('0')
  await deck.getByLabel('Camera preset').selectOption('trap')
  await expect(cut).toHaveValue('1')
  await expect(cut).toHaveAttribute('min','0.85')
  await deck.getByLabel('Camera preset').selectOption('hero')
  await expect(cut).toHaveAttribute('min','0')
})

for (const mode of ['native','popover','fixed'] as const) {
  test('fullscreen keeps transport, captions and DEMO with the stage, ' + mode, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    if (mode !== 'native') await page.addInitScript(mode => {
      Object.defineProperty(document, 'fullscreenEnabled', {value:false})
      if (mode === 'fixed') Object.defineProperty(HTMLElement.prototype,'showPopover',{value:undefined})
    },mode)
    const deck = await openReplay(page,pickSessions().combined)
    const canvas = deck.locator('canvas')
    const before = (await canvas.boundingBox())!
    await deck.getByRole('button', {name:'Fullscreen',exact:true}).click()
    await expect(deck.getByRole('button', {name:'Exit fullscreen'})).toBeVisible()
    await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(before.height)
    const host = deck.locator(mode === 'native' ? '.visual:fullscreen' : mode === 'popover' ? '.visual:popover-open' : '.fixed-screen .visual.expanded')
    await expect.poll(() => host.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 720 })
    const frame = (await canvas.boundingBox())!
    const caption = (await host.locator('.captions').boundingBox())!
    expect(frame.width).toBe(1280)
    expect(frame.y + frame.height).toBeLessThanOrEqual(caption.y + 1)
    await expect(host.getByRole('group', {name:'Playback'})).toBeVisible()
    await expect(host.getByTitle('Synthetic demo data')).toBeVisible()
    const disclaimer = host.locator('.full-disclaimer')
    await expect(disclaimer).toContainText('Reconstruction')
    await expect(disclaimer).toHaveCSS('white-space', 'normal')
    await host.getByRole('button', { name: 'Play', exact: true }).click()
    await canvas.focus()
    await expect(host.getByRole('group', { name: 'Playback' })).toHaveCSS('opacity', '0')
    await expect(disclaimer).toHaveCSS('opacity', '1')
    await page.mouse.move(60, 80)
    await expect(host.getByRole('group', { name: 'Playback' })).toHaveCSS('opacity', '1')
    await host.getByRole('button', { name: 'Pause', exact: true }).click()
    await canvas.focus()
    await page.keyboard.press('f')
    await expect(deck.getByRole('button', {name:'Fullscreen',exact:true})).toBeVisible()
    await expect(host).toHaveCount(0)
    await canvas.focus()
    await page.keyboard.press('f')
    await expect(host).toBeVisible()
    if (mode !== 'native') await page.keyboard.press('Escape')
    else await deck.getByRole('button', {name:'Exit fullscreen'}).click()
    await expect(host).toHaveCount(0)
  })
}

test('playback announces state transitions without updating the live region for each tick', async ({ page }) => {
  const deck = await openReplay(page,pickSessions().combined)
  const scrub = deck.getByLabel('Replay time')
  const live = deck.locator('[role="status"][aria-live="polite"]')
  await deck.locator('.events li').filter({has:page.locator('summary', {hasText:/Urination\b/})}).getByRole('button').click()
  const start = Number(await scrub.inputValue())
  await deck.getByRole('button', {name:'Play',exact:true}).click()
  await expect(live).toContainText(/Playing/)
  await live.evaluate(el => {
    el.setAttribute('data-changes','0')
    const observer = new MutationObserver(() => el.setAttribute('data-changes',String(Number(el.getAttribute('data-changes')) + 1)))
    observer.observe(el, {subtree:true,characterData:true,childList:true})
  })
  await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(start + .25)
  expect(Number(await live.getAttribute('data-changes'))).toBeLessThan(3)
  await deck.getByRole('button', {name:'Pause',exact:true}).click()
  await expect(live).toHaveText(/^Paused at \d+:\d\d\.\d modeled time$/)
  const flush = deck.locator('.events li').filter({has:page.locator('summary .name', {hasText:/^Flush/})}).first()
  await flush.getByRole('button').click()
  await scrub.fill((Number(await scrub.inputValue()) - 0.75).toFixed(2))
  await deck.getByRole('button', {name:'Play',exact:true}).click()
  await expect(live).toHaveText('Flush')
  await scrub.focus()
  await page.keyboard.press('End')
  await expect(live).toHaveText('Replay ended')
})

test('dragging the replay time resumes a playing replay and leaves a paused replay paused', async ({ page }) => {
  const deck = await openReplay(page, pickSessions().combined)
  const time = deck.getByRole('slider', { name: 'Replay time' })
  const play = deck.getByRole('button', { name: 'Play', exact: true })
  const pause = deck.getByRole('button', { name: 'Pause', exact: true })
  const duration = Number(await time.getAttribute('max'))
  for (const running of [true, false]) {
    if (running) await play.click()
    else await pause.click()
    await time.scrollIntoViewIfNeeded()
    const box = (await time.boundingBox())!
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * .25, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .5, y, { steps: 4 })
    await expect(play).toBeVisible()
    const selected = Number(await time.inputValue())
    expect(selected).toBeGreaterThan(duration * .45)
    expect(selected).toBeLessThan(duration * .55)
    await page.mouse.up()
    if (running) {
      await expect(pause).toBeVisible()
      await expect.poll(async () => Number(await time.inputValue())).toBeGreaterThan(selected)
    } else {
      await expect(play).toBeVisible()
      expect(await time.inputValue()).toBe(String(selected))
    }
  }
})

test('the stage ring stays legible in both themes and forced colors preserves transport and trace shapes', async ({ page }) => {
  const deck = await openReplay(page,pickSessions().combined)
  const canvas = deck.locator('canvas')
  for (const theme of ['light','dark']) {
    await page.getByLabel('Appearance').selectOption(theme)
    await page.keyboard.press('Tab')
    await canvas.focus()
    await expect(canvas).toHaveCSS('outline-color','rgb(182, 236, 215)')
    await expect(canvas).toHaveCSS('outline-style','solid')
  }
  await page.emulateMedia({forcedColors:'active'})
  await expect(deck.getByRole('button', {name:'Play',exact:true}).locator('svg')).toHaveAttribute('fill','currentColor')
  const trace = deck.getByRole('toolbar')
  await expect(trace.locator('.segment').first()).toHaveCSS('border-top-style','solid')
  await expect(trace.locator('.cursor').first()).toHaveCSS('border-left-style','dashed')
})

test('each active caption has its own visible provenance and each physical row describes the event', async ({ page }) => {
  // With every row at startTime (F1 to F12) a device visit no longer stacks two captions,
  // so take the first demo moment that does: a manual or photo record, whose source note
  // runs beside a measured caption. The source note is the provenance itself and carries
  // no evidence badge; every other chip carries its own.
  const data = demoDerivedJson() as unknown as DerivedDataset
  let at = 0
  const session = data.sessions.find(s => {
    const compiled = compileForDataset(s, data)
    if (!compiled.ok) return false
    const chart = narrativeScript(compiled.script, s)
    for (let t = 0; t < chart.durationS; t += .25) {
      const active = activeCaptions(chart, t)
      if (active.length > 1 && active.some(c => c.kind)) { at = t; return true }
    }
    return false
  })!
  const deck = await openReplay(page, session.id)
  await deck.getByLabel('Replay time').fill(at.toFixed(2))
  const chips = deck.locator('.captions .caption')
  await expect.poll(() => chips.count()).toBeGreaterThan(1)
  for (const chip of await chips.all()) {
    const text = await chip.innerText()
    if (/^(Manual entry|Logged from a photo)/.test(text)) await expect(chip.locator('.badge')).toHaveCount(0)
    else await expect(chip.locator('.badge')).toBeVisible()
  }
  await expect(deck.locator('.events summary small').first()).toContainText('modeled timing')
  await page.goto('/#/playground')
  await expect(page.getByRole('complementary', { name: 'Made-up input controls' })).toHaveCSS('position', 'sticky')
})

for (const width of [390, 1440]) {
  test(`caption changes keep the ${width}px stage and transport in place`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const deck = await openReplay(page, pickSessions().combined)
    const scrub = deck.getByLabel('Replay time')
    const captions = deck.locator('.captions .caption')
    const layout = () => deck.evaluate(el => {
      const stage = el.querySelector('.stage')!.getBoundingClientRect()
      const transport = el.querySelector('[aria-label="Playback"]')!.getBoundingClientRect()
      const scrub = el.querySelector('[aria-label="Replay time"]')!.getBoundingClientRect()
      return { height: stage.height, transportOffset: transport.top - stage.top, trackLeft: scrub.left, trackWidth: scrub.width }
    })
    await scrub.fill('0')
    await expect(captions).toHaveCount(0)
    const empty = await layout()
    for (const second of ['2', '6']) {
      await scrub.fill(second)
      await expect(captions.first()).toBeVisible()
      await expect.poll(layout).toEqual(empty)
    }
    await scrub.fill('0')
    await expect(captions).toHaveCount(0)
    await expect.poll(layout).toEqual(empty)
  })
}

for (const [width, height] of [[1280, 800], [1440, 900]] as const) {
  test(`the replay on both desktop routes uses the available height at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    for (const route of ['overview', 'session']) {
      if (route === 'overview') {
        await page.goto('/#/')
        const preview = page.getByRole('region', { name: 'Replay preview' })
        const play = preview.getByRole('button', { name: 'Play', exact: true })
        await expect(play).toBeEnabled()
        await expect(play).toBeInViewport({ ratio: 1 })
        await expect(preview.getByRole('slider', { name: 'Replay time' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => scrollY)).toBe(0)
        await play.click()
        await page.getByRole('button', { name: 'Pause', exact: true }).click()
      } else {
        await openReplay(page, pickSessions().combined)
        const title = (await page.getByRole('heading', { name: 'Session detail' }).boundingBox())!
        const meta = (await page.locator('.session-head .summary').boundingBox())!
        expect(meta.y).toBeLessThan(title.y + title.height)
        expect(meta.x).toBeGreaterThan(title.x + title.width)
      }
      const replay = page.getByRole('region', { name: 'Session replay', exact: true })
      await expect(replay.locator('canvas')).toHaveAttribute('data-renderer', '3d')
      await page.evaluate(() => scrollTo(0, 0))
      const frame = (await replay.locator('canvas').boundingBox())!
      expect(frame.height).toBeGreaterThanOrEqual(420)
      expect(frame.width / frame.height).toBeLessThanOrEqual(16 / 9 + .01)
      await expect(replay.getByRole('button', { name: 'Play', exact: true })).toBeInViewport({ ratio: 1 })
      await expect(replay.getByRole('slider', { name: 'Replay time' })).toBeInViewport({ ratio: 1 })
      expect(await replay.locator('button.play').evaluate(el => innerHeight - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(16)
    }
  })
}

test('changing in-stage cutaway and quality keeps the running scene in view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const replay = await openReplay(page, pickSessions().combined)
  const scrub = replay.getByLabel('Replay time')
  await scrub.fill('2')
  await replay.getByRole('button', { name: 'Play', exact: true }).click()
  const stage = replay.locator('.stage')
  const cut = stage.getByRole('slider', { name: 'Cutaway', exact: true })
  const quality = stage.getByRole('combobox', { name: 'Quality', exact: true })
  await expect(cut).toBeInViewport({ ratio: 1 })
  await expect(quality).toBeInViewport({ ratio: 1 })
  await cut.fill('0.6')
  await quality.selectOption('low')
  await expect(replay.locator('canvas')).toBeInViewport({ ratio: 1 })
  const after = Number(await scrub.inputValue())
  await expect.poll(async () => Number(await scrub.inputValue())).toBeGreaterThan(after)
})

for (const [width, height] of [[360,800], [390,844], [1280,800], [3840,2160]] as const) {
  test(`modeled origin shares the camera row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await serveStageExamples(page)
    const replay = await openReplay(page, 'SE-08ebde3a-d63d-a23e-eb1d-cb4bdadf8e2d')
    await replay.getByLabel('Replay time').fill('8.2')
    const badge = replay.getByText('Modeled origin', { exact: true })
    await expect(badge).toBeVisible()
    const camera = replay.getByRole('combobox', { name: 'Camera preset', exact: true })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(replay.getByRole('slider', { name:'Replay time' })).toBeInViewport({ ratio:1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const [b, c, full] = await Promise.all([badge.boundingBox(), camera.boundingBox(),
      replay.getByRole('button', { name: 'Fullscreen', exact: true }).boundingBox()])
    expect(b!.y + b!.height / 2).toBeGreaterThan(c!.y)
    expect(b!.y + b!.height / 2).toBeLessThan(c!.y + c!.height)
    expect(b!.x + b!.width).toBeLessThanOrEqual(c!.x)
    expect(full!.x + full!.width).toBeLessThanOrEqual(width)
  })
}
