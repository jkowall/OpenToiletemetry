import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { demoDerivedJson, expect, test } from './support.ts'

const demo = demoDerivedJson() as unknown as DerivedDataset

for (const width of [360, 1280]) {
  test(`stool ledger charts, tabs and expanded tables fit ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 })
    await page.goto('/#/stool')
    const chart = page.getByRole('region', { name: 'Bristol distribution', exact: true })
    await expect(chart.locator('svg')).toBeVisible()
    await page.screenshot({ path: info.outputPath('stool-' + width + '.png') })
    await chart.locator('summary').click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('tab', { name: 'Timing and paper' }).click()
    for (const title of ['Time of day', 'Paper use by Bristol type', 'Session timing']) {
      const region = page.getByRole('region', { name: title, exact: true })
      await expect(region.locator('svg')).toBeVisible()
      await region.locator('summary').click()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('tab', { name: 'Classes and estimates' }).click()
    await expect(page.getByRole('heading', { name: 'Reported classes' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('stool distribution counts, calendar types, and paper count groups agree with source sessions', async ({ page }) => {
  await page.goto('/#/stool')
  const chart = page.getByRole('region', { name: 'Bristol distribution', exact: true })
  await chart.locator('summary').click()
  const firstWeek = (await chart.locator('tbody tr').first().getByRole('cell').allTextContents()).slice(0, 2)
  const observations = demo.sessions.filter(s => s.localDay >= firstWeek[0]! && s.localDay <= firstWeek[1]!)
  for (let i = 0; i < 7; i++) {
    const count = observations.filter(s => s.metrics[M.stoolBristol]?.v === i + 1).length
    await expect(chart.locator('tbody tr').nth(i).getByRole('cell').nth(3)).toHaveText(String(count))
  }
  await page.getByRole('radio', { name: 'Calendar' }).focus()
  await page.keyboard.press('Space')
  const calendar = page.getByRole('region', { name: 'Bristol calendar', exact: true })
  const day = [...observations].reverse().find(s => typeof s.metrics[M.stoolBristol]?.v === 'number')!
  await expect(calendar.getByRole('row').filter({ has: page.getByRole('cell', { name: day.localDay, exact: true }) }).getByRole('cell').nth(1))
    .toHaveText(day.metrics[M.stoolBristol]!.v + ' (measured)')

  await page.getByRole('tab', { name: 'Timing and paper' }).click()
  const paper = page.getByRole('region', { name: 'Paper use by Bristol type', exact: true })
  await paper.locator('summary').click()
  const cells = await paper.locator('tbody tr').first().getByRole('cell').allTextContents()
  const count = demo.sessions.filter(s => s.metrics[M.stoolBristol]?.v === parseInt(cells[0]!, 10) &&
    s.metrics[M.stoolTpWads]?.v === parseInt(cells[1]!, 10)).length
  expect(cells[2]).toBe(String(count))
})

test('a single-session estimate carries its band or missing-band explanation and stays outside charts', async ({ page }) => {
  const ds = demoDerivedJson() as unknown as DerivedDataset
  const latest = ds.sessions.findLast(s => s.hasStool && s.stool)!
  latest.metrics[M.stoolLength] = { v: 12.1, kind: 'modeled' }
  latest.metrics[M.stoolExtrusionSpeed] = { v: 1.2, lo: .8, hi: 1.9, kind: 'modeled' }
  await page.route('**/data/derived.json', route => route.fulfill({ json: ds }))
  await page.goto('/#/stool')
  await expect(page.getByRole('region', { name: 'Bristol distribution', exact: true }).locator('.badge.modeled')).toHaveCount(0)
  await page.getByRole('tab', { name: 'Classes and estimates' }).click()
  const panel = page.getByRole('region', { name: 'Single-session estimates' })
  await panel.getByLabel('Stool session').selectOption(latest.id)
  await expect(panel.locator('dl > div').filter({ hasText: 'Length' })).toContainText('no band available')
  await expect(panel.locator('dl > div').filter({ hasText: 'Extrusion speed' })).toContainText('Range 0.8 to 1.9 cm/s')
  await expect(panel.locator('.badge.modeled')).toHaveCount(3)
  await expect(panel.locator('svg')).toHaveCount(0)
})
