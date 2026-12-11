import type { CDPSession } from '@playwright/test'
import { demoSessions, expect, openReplay, pickSessions, test } from './support.ts'

async function contextCounts(cdp: CDPSession, type: 'WebGL2RenderingContext' | 'AudioContext') {
  const objectGroup = 'count-stage-contexts'
  try {
    const prototype = await cdp.send('Runtime.evaluate', { expression: type + '.prototype', objectGroup })
    const { objects } = await cdp.send('Runtime.queryObjects', { prototypeObjectId: prototype.result.objectId!, objectGroup })
    const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: objects.objectId,
      functionDeclaration: type === 'WebGL2RenderingContext'
        ? 'function () { return [this.length, this.filter(c => !c.isContextLost()).length] }'
        : "function () { return [this.length, this.filter(c => c.state !== 'closed').length] }",
      returnByValue: true })
    return result.value as [reachable: number, live: number]
  } finally { await cdp.send('Runtime.releaseObjectGroup', { objectGroup }) }
}

test('twelve session mounts release their audio and graphics contexts across same-document routes', async ({ page }) => {
  test.setTimeout(180_000)
  const ids = demoSessions().filter(s => s.voids.some(v => (v.volumeMl ?? 0) > 0)).slice(0, 12).map(s => s.id)
  expect(ids).toHaveLength(12)
  const region = await openReplay(page, ids[0]!)
  const cdp = await page.context().newCDPSession(page)
  try {
    for (const id of ids) {
      await page.evaluate(hash => { location.hash = hash }, '/session/' + encodeURIComponent(id))
      await expect(region.locator('canvas')).toHaveAttribute('data-renderer', '3d')
      await region.getByText('Replay controls', { exact: true }).click()
      await region.getByLabel('Sound', { exact: true }).check()
      expect((await contextCounts(cdp, 'WebGL2RenderingContext'))[1]).toBe(1)
      expect((await contextCounts(cdp, 'AudioContext'))[1]).toBe(1)
      await page.evaluate(() => { location.hash = '/metrics' })
      await expect(region).toHaveCount(0)
    }
    await expect.poll(async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      const gl = await contextCounts(cdp, 'WebGL2RenderingContext')
      const audio = await contextCounts(cdp, 'AudioContext')
      // Chromium can retain a wrapper while delivering its final context event.
      return gl[0] <= 1 && audio[0] <= 1 && gl[1] === 0 && audio[1] === 0
    }).toBe(true)
  } finally { await cdp.detach() }
})

test('missing routes and missing sessions have a way back and never allocate a stage', async ({ page }) => {
  for (const [hash, heading] of [['/unlisted-page', 'Page not found'], ['/session/missing-fixture', 'Session not found']]) {
    await page.goto('/#' + hash)
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: /overview/i })).toBeVisible()
    await expect(page.locator('canvas[data-renderer]')).toHaveCount(0)
  }
})

test('scrolling the stage off screen suspends the replay clock until it comes back', async ({ page }) => {
  const region = await openReplay(page, pickSessions().urine)
  const canvas = region.locator('canvas')
  const play = region.getByRole('button', { name: 'Play', exact: true })
  const pause = region.getByRole('button', { name: 'Pause', exact: true })
  const time = region.getByRole('slider', { name: 'Replay time' })
  await play.click()
  await expect(pause).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(canvas).not.toBeInViewport()
  await expect(play).toBeVisible()
  const stopped = await time.inputValue()
  // Wait for real frame opportunities, without relying on a sleep duration.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await time.inputValue()).toBe(stopped)
  await canvas.scrollIntoViewIfNeeded()
  await expect(pause).toBeVisible()
  await expect.poll(async () => Number(await time.inputValue())).toBeGreaterThan(Number(stopped))
})
