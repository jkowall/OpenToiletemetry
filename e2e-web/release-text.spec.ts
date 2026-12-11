// Release-gate wording in the rendered dashboard: readouts, coverage, trends and the flow lab.
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { fmtPercent } from '#source/ui-core/lib/format.ts'
import { demoDerivedJson, expect, openReplay, test } from './support.ts'

test.use({ reducedMotion: 'reduce' })

test('honesty F1: a void without device flow shows no number under the average flow or flow time', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  // flowAvailable gates the peak only; a void with an average and no peak is not one
  // without device flow (H3), so both flags must be off.
  const session = data.sessions.find(s => s.voids.length === 1 && !s.voids[0]!.flowAvailable && !s.voids[0]!.avgFlowAvailable &&
    (s.voids[0]!.volumeMl ?? 0) > 0 && (s.voids[0]!.activeS ?? 0) > 0)
  if (!session) throw new Error('The demo fixture needs a void with volume and active time but no flow.')
  const region = await openReplay(page, session.id)
  const hud = region.locator('[aria-label="Replay HUD"]')
  await expect(hud.locator(`[data-metric="${M.urineFlowAvg}"]`).first()).toContainText('not measured')
  for (const id of [M.urineFlowAvg, M.urineFlowTime]) {
    for (const text of await hud.locator(`[data-metric="${id}"]`).allInnerTexts()) expect(text).not.toMatch(/\d/)
  }
  await expect(hud).not.toContainText('Average flow (volume / active time)')
})

test('release C4: the overview reports timing coverage and field completeness separately', async ({ page }) => {
  await page.goto('/#/')
  const coverage = page.getByRole('region', { name: 'Coverage' }).or(page.locator('.window'))
  await expect(coverage.first()).toContainText('Days meeting timing coverage')
  await expect(coverage.first()).toContainText('Of those, days with a volume for every void')
  await expect(page.locator('body')).not.toContainText('Days with complete coverage')
})

test('H3: the overview names the flow pair and the usable average as separate rows', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  await page.goto('/#/')
  const coverage = page.getByRole('region', { name: 'Coverage' }).or(page.locator('.window')).first()
  const pair = coverage.locator('div', { has: page.locator('dt', { hasText: /^Voids with average and peak flow$/ }) })
  const avg = coverage.locator('div', { has: page.locator('dt', { hasText: /^Voids with average flow$/ }) })
  await expect(pair).toContainText(fmtPercent(data.coverage.flowCoverage))
  await expect(avg).toContainText(fmtPercent(data.coverage.avgFlowCoverage))
  await expect(coverage).not.toContainText('Voids with usable flow')
})

test('honesty F6: the prior median sits beside the value of the same day', async ({ page }) => {
  const data = demoDerivedJson() as unknown as DerivedDataset
  const base = data.baselines[M.dayUrineVolume]!
  const latest = base.findLast(b => b.value !== null)!
  await page.goto('/#/trends?m=' + encodeURIComponent(M.dayUrineVolume))
  const tiles = page.getByLabel('Trend summary')
  await expect(tiles).toContainText('Before ' + latest.day)
  if (base.at(-1)!.value === null) await expect(tiles.getByTestId('withheld-day')).toContainText(base.at(-1)!.day)
})

test('release M3 and honesty F5: the flow lab names the fit and its window', async ({ page }) => {
  await page.goto('/#/flow')
  const fit = page.getByRole('complementary', { name: 'Personal fit' })
  await expect(fit.getByRole('heading', { level: 3 }).first()).toContainText(/Peak flow at 300 mL, all eligible voids \(n = \d+\)/)
  await expect(fit).toContainText('not the mean')
  await expect(fit).not.toContainText('for the fitted mean')
  await expect(fit).toContainText('trailing 90 days')
  await page.goto('/#/trends?m=' + encodeURIComponent(M.dayQmaxAt300))
  await expect(page.getByTestId('fit-window')).toContainText('trailing 90 days')
})

test('R2-m1: the locked state gives the address shape and says the key is kept per tab', async ({ page, guard }) => {
  guard.allow(/\b401\b.*derived\.json|derived\.json.*\b401\b/i)
  await page.route('**/data/derived.json', route => route.fulfill({ status: 401, body: 'Unauthorized' }))
  await page.goto('/#/')
  await expect(page.getByRole('heading', { level: 1, name: 'Open the server URL' })).toBeVisible()
  const message = page.getByTestId('locked-message')
  await expect(message).toContainText('http://127.0.0.1:<port>/#k=...')
  await expect(message).toContainText('the key is kept per tab and per address')
  await expect(page.getByRole('button', { name: 'Check access again' })).toBeVisible()
})
