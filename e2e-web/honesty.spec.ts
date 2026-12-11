import {
  canvasText, clearCanvasText, demoContextJson, demoDerivedJson, downloadBytes, expect,
  identifyingTexts, measureBand, openReplay, pickSessions, recordCanvasText, test, truncated,
} from './support.ts'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { NON_AFFILIATION, NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE, WELLNESS_NOTE } from '../src/contracts/legal.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { fmtNumber, formatMetricValue } from '#source/ui-core/lib/format.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeScript } from '../web/lib/narrative.ts'

const sessions = pickSessions()
test('HUD and transcript name the evidence for each readout', async ({ page }) => {
  const region = await openReplay(page, sessions.urine)
  await expect(page.locator('.demo-banner')).toContainText(/Synthetic data.*does not describe a real person/)
  await expect(page.getByRole('contentinfo').getByText(NON_AFFILIATION, { exact: true })).toBeVisible()
  await expect(page.getByRole('contentinfo').getByText(WELLNESS_NOTE, { exact: true })).toBeVisible()
  const disclaimer = region.locator('.disclaimer')
  await expect(disclaimer).toContainText('Driven by the measured values of this session')
  await expect(disclaimer).toContainText(/modeled/i)
  await expect(disclaimer).toContainText(`${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`)
  await expect(region.getByTitle('Synthetic demo data')).toHaveText('DEMO')
  const canvas = region.locator('canvas')
  await expect(canvas).toHaveAccessibleName(/modeled session reconstruction/i)
  const events = region.getByRole('region', { name: 'What you are seeing' })
  await expect(canvas).toHaveAccessibleDescription(/\S/)
  await expect(events).toContainText(/measured.*derived.*modeled/s)
  for (const kind of ['measured', 'derived', 'modeled']) {
    const badges = events.locator(`ol .badge[data-kind="${kind}"]`)
    expect(await badges.count()).toBeGreaterThan(0)
    await expect(badges.first()).toContainText(kind)
  }
  const hud = region.locator('[aria-label="Replay HUD"]')
  const facts = hud.locator('.fact')
  await expect(facts.first()).toBeVisible()
  await expect(facts.filter({ has: page.locator('.missing') }).locator('.badge')).toHaveCount(0)
  expect(await facts.locator('.badge, .missing').count()).toBe(await facts.count())
})

test('missing flow yields a textual HUD placeholder without a provenance badge', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  const session = data.sessions.find(s => s.id === sessions.urine)!
  for (const v of session.voids) {
    v.flowAvailable = false
    v.qAvgMlS = null
    v.qMaxMlS = null
    for (const key of ['urine.flow.avg', 'urine.flow.max']) v.metrics[key] = { v: null, reason: 'Flow was not measured.' }
  }
  const compilation = compileForDataset(session, data)
  if (!compilation.ok) throw new Error(compilation.error)
  const row = compilation.script.hud.find(item => /not measured/i.test(item.value))
  if (!row) throw new Error('the fixture needs a missing flow reading')
  await page.route('**/data/derived.json', route => route.fulfill({ json: data }))
  const region = await openReplay(page, session.id)
  if (row.t0 !== undefined) await region.getByLabel('Replay time').fill((row.t0 + .1).toFixed(2))
  const missing = region.locator('[aria-label="Replay HUD"] .fact').filter({ hasText: 'not measured' })
  await expect(missing.first()).toBeVisible()
  await expect(missing.locator('.badge')).toHaveCount(0)
})

for (const [name, width] of [['PNG, this frame', 1600], ['Share card (PNG)', 1200]] as const) {
  test(`${name} burns the reconstruction label and DEMO into the download without identifiers`, async ({ page }) => {
    await recordCanvasText(page)
    const region = await openReplay(page, sessions.combined)
    await region.getByRole('button', { name: 'Export', exact: true }).click()
    const choice = region.getByRole('button', { name, exact: true })
    await expect(choice).toBeEnabled()
    await clearCanvasText(page)
    const downloadReady = page.waitForEvent('download')
    await choice.click()
    const download = await downloadReady
    const bytes = await downloadBytes(download)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.length).toBeGreaterThan(5000)
    expect(bytes.readUInt32BE(16)).toBe(width)
    // Read back the downloaded image, independently of the text calls recorded during rendering.
    if (width === 1600) {
      const footer = await measureBand(page, bytes, .95, .99)
      expect(footer.colours).toBeGreaterThan(8)
      expect(footer.inkShare).toBeGreaterThan(.005)
    }
    const burned = await canvasText(page, 'export')
    const joined = burned.join(' ').replace(/\s+/g, ' ')
    expect(joined).toContain(`${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`)
    expect(joined).toMatch(/\bDEMO\b/)
    expect(truncated(burned)).toEqual([])
    expect(identifyingTexts([...burned, download.suggestedFilename()], sessions.combined)).toEqual([])
  })
}

test('system monospace typography requires no bundled font under the production font policy', async ({ page }) => {
  const response = await page.goto('/#/session/' + sessions.urine)
  expect(response?.headers()['content-security-policy']).toContain("font-src 'none'")
  await expect(page.locator('.read-clock')).toBeVisible()
  const font = await page.evaluate(async () => {
    await document.fonts.ready
    return {
      family: getComputedStyle(document.querySelector('.read-clock')!).fontFamily,
      faces: document.fonts.size,
      requests: performance.getEntriesByType('resource').filter(e => /\.woff2(?:\?|$)/.test(e.name)).length,
    }
  })
  expect(font.family).toContain('ui-monospace')
  expect(font.faces).toBe(0)
  expect(font.requests).toBe(0)
})

test('the combined session event list labels both observations and reconstructions', async ({ page }) => {
  const replay = await openReplay(page, sessions.combined)
  const events = replay.getByRole('region', { name: 'What you are seeing' })
  for (const kind of ['measured', 'modeled']) {
    const badge = events.locator(`ol [data-kind="${kind}"].badge`).first()
    await expect(badge).toHaveText(new RegExp(kind, 'i'))
  }
})

test('the playground identifies made-up inputs above and beside the reconstruction', async ({ page }) => {
  await page.goto('/#/playground')
  await expect(page.getByText('MADE-UP INPUTS', { exact: true }).first()).toBeVisible()
  const replay = page.getByRole('region', { name: 'Session replay', exact: true })
  await expect(replay.locator('.disclaimer')).toContainText('Driven by the made-up inputs on this page')
  await expect(replay.locator('.disclaimer')).toContainText(RECONSTRUCTION_NOTE)
  await expect(replay.locator('canvas')).toHaveAccessibleName(/modeled reconstruction from made-up inputs/i)
})

test('the flow lab labels the modeled curve and its measured inputs separately', async ({ page }) => {
  await page.goto('/#/flow')
  await expect(page.getByRole('heading', { name: 'Reconstructed flow curves' })).toBeVisible()
  const curve = page.getByRole('region', { name: 'Flow curve for one void', exact: true })
  await expect(curve.getByRole('heading', { name: 'Flow curve for one void' })).toBeVisible()
  await expect(curve.locator('header [data-kind="modeled"]')).toBeVisible()
  const source = page.getByRole('complementary', { name: 'Reconstruction inputs' })
  for (const label of ['Measured peak flow', 'Measured average flow']) {
    const row = source.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })
    await expect(row.locator('[data-kind="measured"]')).toBeVisible()
  }
})

test('context explains exploratory comparisons and small samples', async ({ page }) => {
  const weather = demoContextJson().files.find(f => f.source === 'demo-weather')!
  await page.route('**/data/context.json', route => route.fulfill({ json: { schemaVersion: 1, files: [
    { ...weather, points: weather.points.slice(0, 1) },
  ] } }))
  await page.goto('/#/context')
  await expect(page.getByText('This is exploratory viewing, not an analysis: two lines moving together on a chart is often chance or a shared third thing.', { exact: false })).toBeVisible()
  await expect(page.getByText('A coefficient on so few days would mostly reflect chance, so none is calculated.', { exact: true })).toBeVisible()
  await expect(page.locator('.readout')).not.toContainText('Spearman rank correlation')
})

test('a missing session duration keeps the primary label and the engine reason on both routes', async ({ page }) => {
  const reason = 'The end time was not supplied.'
  const session = { id: 'missing-duration', metrics: { [M.sessionDuration]: { v: null, reason } } }
  await page.route('**/data/derived.json', route => route.fulfill({ json: { schemaVersion: 1, days: [], registry: [], sessions: [session] } }))
  await page.goto('/#/')
  const recent = page.getByRole('region', { name: 'Recent sessions' }).getByRole('link')
  await expect(recent.getByText('duration not measured', { exact: true })).toBeVisible()
  await expect(recent.getByText(reason, { exact: true })).toBeVisible()
  await recent.click()
  const header = page.locator('.session-duration')
  await expect(header.getByText('duration not measured', { exact: true })).toBeVisible()
  await expect(header.getByText(reason, { exact: true })).toBeVisible()
})

test('metric links lead to the engine subtotal and the published loose-stool length reason', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  const example = data.sessions.findLast(s => (s.stool?.bristol ?? 0) >= 6 && s.metrics[M.stoolLength]?.v === null)!
  // Keep this session as the registry's example while preserving every engine value and source.
  data.sessions = [example]
  await page.route('**/data/derived.json', route => route.fulfill({ json: data }))
  const total = data.lifetime[M.lifetimeStoolLength]!
  const formatted = (id: string, mv: typeof total) => formatMetricValue(data.registry.find(d => d.id === id), mv).text
  await page.goto('/#/metrics?m=' + M.lifetimeStoolLength)
  await expect(page.locator('main data.amount')).toHaveAttribute('value', String(total.v))
  await expect(page.locator('main .source')).toHaveText(total.src!)
  await page.getByRole('link', { name: /Lifetime on Overview/ }).click()
  const ledger = page.getByRole('region', { name: 'Lifetime', exact: true }).locator('dl > div').filter({ hasText: 'Estimated stool length' })
  await expect(ledger.locator('data.amount')).toHaveAttribute('value', String(total.v))
  await expect(ledger.locator('.amount')).toHaveText(fmtNumber(Number(total.v), 0) + '\u202fm')
  await expect(ledger.getByTestId('lifetime-src')).toHaveText(total.src!)
  await expect(ledger.getByText('Bristol 1 to 5 only, with reported size classes. Loose stool (Bristol 6 to 7), sessions without a Bristol type and sessions without size classes are not modeled. Bristol 1 pieces count end to end.', { exact: true })).toBeVisible()
  await page.goto('/#/metrics?m=' + M.stoolLength)
  await expect(page.locator('main .missing')).toContainText(example.metrics[M.stoolLength]!.reason!)
  await page.getByRole('link', { name: /Open session detail/ }).click()
  const table = page.locator('details.all-metrics')
  await table.locator('summary').click()
  for (const id of [M.stoolLength, M.stoolExtrusionSpeed]) {
    const metric = example.metrics[id]!
    const row = table.getByRole('row').filter({ has: page.getByText(id, { exact: true }) })
    if (metric.v === null) {
      await expect(row.getByRole('rowheader')).not.toContainText('(modeled)')
      await expect(row).toContainText(metric.reason!)
      await expect(row.locator('.badge')).toHaveCount(0)
      continue
    }
    await expect(row.locator('data.amount')).toHaveAttribute('value', String(metric.v))
    await expect(row.locator('.amount')).toContainText(formatted(id, metric))
    await expect(row.locator('[data-kind="modeled"]')).toBeVisible()
    if (metric.src) {
      await row.getByRole('button').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText(metric.src, { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: 'Close' }).click()
    }
  }
})

for (const bristol of [6, 7]) {
  test(`Bristol ${bristol} keeps its reported class and explains both unavailable dimensions`, async ({ page }) => {
    const data = demoDerivedJson() as unknown as DerivedDataset
    const session = data.sessions.find(s => !s.hasUrination && s.stool?.bristol === bristol && s.stool.diameter)!
    const compiled = compileForDataset(session, data)
    if (!compiled.ok) throw new Error(compiled.error)
    const stool = narrativeScript(compiled.script, session).events.find(e => e.kind === 'stool')!
    await recordCanvasText(page)
    const deck = await openReplay(page, session.id)
    const event = deck.locator('.events li').filter({ has: page.locator('summary .name', { hasText: /^Stool 1\b/ }) })
    await event.getByRole('button').click()
    await deck.getByLabel('Replay time').fill(((stool.t0 + stool.t1) / 2).toFixed(2))
    const hud = deck.getByRole('region', { name: 'Replay HUD' })
    for (const surface of [hud, event]) {
      for (const id of [M.stoolLength, M.stoolExtrusionSpeed]) {
        const row = surface.locator('[data-metric="' + id + '"]')
        await expect(row.locator('.missing')).toHaveText(session.metrics[id]!.reason!)
        await expect(row.locator('dt')).not.toContainText('(modeled)')
        await expect(row.locator('.badge')).toHaveCount(0)
      }
      const reported = surface.locator('[data-metric="' + M.stoolDiameterClass + '"]')
      await expect(reported.locator('.value')).toHaveText(session.stool!.diameter!)
      await expect(reported.locator('.badge')).toHaveAttribute('data-kind', 'measured')
    }
    await expect(event.locator('dt').filter({ hasText: /^(?:Pieces|Diameter(?: \(.*\))?)$/ })).toHaveCount(0)

    await deck.getByRole('button', { name: 'Export', exact: true }).click()
    await clearCanvasText(page)
    const download = page.waitForEvent('download')
    await deck.getByRole('button', { name: 'PNG, this frame' }).click()
    await download
    const burned = await page.evaluate(() => {
      const recorded = window as unknown as { __otmText: { text: string; live: boolean }[] }
      return recorded.__otmText.filter(r => !r.live).map(r => r.text).join(' ').replace(/\s+/g, ' ')
    })
    expect(burned).toContain('Length and extrusion speed: not modeled for Bristol 6 to 7')
    expect(burned).not.toContain('~ modeled Length and extrusion speed')

    await page.goto('/#/stool')
    await page.getByRole('tab', { name: 'Classes and estimates' }).click()
    const panel = page.getByRole('region', { name: 'Single-session estimates' })
    await panel.getByLabel('Stool session').selectOption(session.id)
    for (const [label, id] of [['Length', M.stoolLength], ['Extrusion speed', M.stoolExtrusionSpeed]] as const) {
      const row = panel.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })
      await expect(row).toContainText(session.metrics[id]!.reason!)
      await expect(row.locator('.badge')).toHaveCount(0)
    }
  })
}
