import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { demoDerivedJson, expect, openReplay, pickSessions, test } from './support.ts'

test.use({ reducedMotion: 'reduce' })

for (const fromTotal of [true, false]) {
  const kind = fromTotal ? 'measured' : 'derived'
  test(`session header and replay use the ${kind} duration from the same source`, async ({ page }) => {
    const data = demoDerivedJson() as unknown as DerivedDataset
    const session = data.sessions.find(s => s.id === pickSessions().combined)!
    session.durationS = 336
    session.totalSessionS = fromTotal ? 320 : null
    delete session.metrics[M.sessionDuration]
    await page.route('**/data/derived.json', r => r.fulfill({ json: data }))
    const region = await openReplay(page, session.id)
    const header = page.locator('.session-duration')
    const row = region.locator('[aria-label="Replay HUD"] [data-metric="session.duration"]')
    await expect(header).toContainText(fromTotal ? '5 min 20 s' : '5 min 36 s')
    await expect(row).toContainText(fromTotal ? '320 s' : '336 s')
    await expect(header.locator('.badge')).toHaveAttribute('data-kind', kind)
    await expect(row.locator('.badge')).toHaveAttribute('data-kind', kind)
  })
}

test('the session readouts sit below a full-width stage and recorded observations open on demand', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const region = await openReplay(page, pickSessions().combined)
  const stage = await region.locator('.stage').boundingBox()
  const hud = await region.locator('[aria-label="Replay HUD"]').boundingBox()
  const main = await page.getByRole('main').boundingBox()
  expect(stage!.width).toBeGreaterThan(main!.width * .96)
  expect(hud!.y).toBeGreaterThanOrEqual(stage!.y + stage!.height - 1)
  await region.locator('canvas').press('f')
  await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click()
  await expect(region.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible()
  const section = page.locator('details.record-detail')
  await expect(section.getByRole('heading', { name: 'Voids' })).toBeHidden()
  await section.locator('summary').click()
  await expect(section.getByRole('heading', { name: 'Voids' })).toBeVisible()
  await expect(section.getByRole('heading', { name: 'Stool record' })).toBeVisible()
  for (const theme of ['dark', 'light']) {
    await page.getByLabel('Appearance').selectOption(theme)
    const colours = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return [style.getPropertyValue('--accent'), style.getPropertyValue('--measured')]
    })
    expect(colours[0]).not.toBe(colours[1])
  }
})

test('a void without peak flow or active time keeps the assumed drawing and unavailable observations distinct', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  // The real account sends active-time.pee on every device visit (F5), so the demo has no
  // void without one. Take a pee-only void without flow and withhold its active time.
  const session = data.sessions.find(s => {
    const v = s.voids[0]
    return !s.hasStool && s.voids.length === 1 && v && (v.volumeMl ?? 0) > 0 && v.qAvgMlS === null && v.qMaxMlS === null
  })
  if (!session) throw new Error('The demo fixture needs a void with only volume.')
  const v = session.voids[0]!
  v.activeS = null
  v.metrics[M.urineActiveTime] = { v: null, reason: 'Active time was not measured.' }
  await page.route('**/data/derived.json', r => r.fulfill({ json: data }))
  const region = await openReplay(page, session.id)
  const hud = region.locator('[aria-label="Replay HUD"]')
  for (const id of [M.urineFlowAvg, M.urineFlowMax]) {
    const missing = hud.locator(`[data-metric="${id}"]`)
    await expect(missing.locator('.missing')).toHaveText('not measured')
    await expect(missing.locator('.badge')).toHaveCount(0)
  }
  const list = region.getByRole('region', { name: 'What you are seeing' })
  const event = list.locator('li').filter({ has: page.locator('summary', { hasText: 'Urination 1' }) }).first()
  await event.locator('summary').click()
  await expect(event.locator('.fact').filter({ has: page.locator('dt', { hasText: 'assumed default' }) }).locator('.badge')).toHaveAttribute('data-kind', 'modeled')
  const missing = event.locator('.fact[data-kind="unavailable"]')
  await expect(missing.first().locator('.missing')).toBeVisible()
  await expect(missing.locator('.badge')).toHaveCount(0)
})

test('the overview shows the Bristol readout when the latest demo session is a combined visit', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  // End the demo at its last combined visit: no volume or flow there (F1), so the latest
  // readouts lead with the stool, not with a row of unmeasured urine values (H8).
  const last = data.sessions.findLastIndex(s => s.hasStool && s.hasUrination && s.stool?.bristol != null)
  const latest = data.sessions[last]!
  expect(latest.voids[0]?.volumeMl ?? null).toBeNull()
  data.sessions = data.sessions.slice(0, last + 1)
  await page.route('**/data/derived.json', r => r.fulfill({ json: data }))
  await page.goto('/#/')
  const readouts = page.getByRole('region', { name: 'Latest session readouts' })
  const bristol = readouts.locator('.readout').filter({ has: page.locator('.readout-label', { hasText: /^Bristol type$/ }) })
  await expect(bristol).toBeVisible()
  await expect(bristol).toContainText(String(latest.stool!.bristol))
  await expect(readouts.locator('.readout-label', { hasText: /^Void volume$/ })).toHaveCount(0)
})
