import { readFileSync } from 'node:fs'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { expect, test } from './support.ts'

const demo: DerivedDataset = JSON.parse(readFileSync(new URL('../fixtures/demo/derived.json', import.meta.url), 'utf8'))
const all = demo.sessions.flatMap(s => s.voids)
const usable = all.filter(v => v.flowAvailable)

for (const width of [360, 1280]) {
  test(`flow lab renders its charts at ${width}px and keeps expanded tables in the viewport`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 })
    await page.goto('/#/flow')
    await expect(page.getByRole('heading', { name: 'Flow lab', exact: true })).toBeVisible()
    const charts = page.locator('section:has(> .plot)')
    await expect(charts).toHaveCount(4)
    for (const chart of await charts.all()) {
      await expect(chart.locator('.plot svg')).toBeVisible()
      await chart.getByText('View data as a table', { exact: true }).click()
      await expect(chart.getByRole('table')).toBeVisible()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    for (const chart of await charts.all()) await chart.getByText('View data as a table', { exact: true }).click()
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: info.outputPath(`flow-${width}.png`) })
  })
}

test('flow scatter, histogram and reconstruction table agree with the demo observations', async ({ page }) => {
  const session = demo.sessions.find(s => s.voids.some(v => v.flowAvailable && v.volumeMl! > 0))!
  const v = session.voids.find(v => v.flowAvailable && v.volumeMl! > 0)!
  await page.goto('/#/flow?void=' + encodeURIComponent(session.id + ':' + v.index))
  await expect(page.getByRole('combobox', { name: 'Void to reconstruct' })).toHaveValue(session.id + ':' + v.index)
  const scatter = page.getByRole('region', { name: 'Peak flow against volume', exact: true })
  await scatter.getByText('View data as a table').click()
  const first = scatter.getByRole('row').filter({ has: page.getByRole('cell', { name: v.key, exact: true }) })
  await expect(first.getByRole('cell').nth(1)).toHaveText(String(v.volumeMl))
  await expect(first.getByRole('cell').nth(2)).toHaveText(String(v.qMaxMlS))
  await expect(first.getByRole('cell').nth(3)).toHaveText(String(v.qAvgMlS))
  await page.getByRole('group', { name: 'Flow channel' }).getByText('Average flow', { exact: true }).click()
  const average = page.getByRole('region', { name: 'Average flow against volume', exact: true })
  await expect(average.locator('.plot svg')).toBeVisible()
  await expect(average.locator('.plot [aria-label="area"]')).toHaveCount(0)
  const sidebar = page.getByRole('complementary', { name: 'Personal fit' })
  await expect(sidebar).toContainText(`${usable.length} of ${all.length.toLocaleString('en-US')} voids have usable flow`)
  await sidebar.getByText('Fit method and guards').click()
  await expect(sidebar).toContainText(/adapted from Bray et al/i)
  const histogram = page.getByRole('region', { name: 'Shape factor', exact: true })
  await histogram.getByText('View data as a table').click()
  const bin = 12
  const expected = usable.filter(v => {
    const value = v.metrics[M.urineShapeFactor]?.v
    return typeof value === 'number' && Math.min(19, Math.floor(value / .05)) === bin
  }).length
  await expect(histogram.locator('tbody tr').nth(bin).getByRole('cell').nth(2)).toHaveText(String(expected))
  const curve = page.getByRole('region', { name: 'Flow curve for one void', exact: true })
  await expect(curve.locator('header .badge.modeled')).toBeVisible()
  await curve.getByText('View data as a table').click()
  await curve.getByRole('button', { name: 'Show more rows of All reconstructed flow samples and their peak-position envelope', exact: true }).click()
  const samples = await curve.locator('tbody tr').evaluateAll(rows =>
    rows.map(tr => [...tr.querySelectorAll('td')].map(td => Number(td.textContent!.replaceAll(',', '')))))
  expect(samples[0]).toEqual([0, 0, 0, 0])
  expect(samples.at(-1)![0]).toBeCloseTo(v.volumeMl! / v.qAvgMlS!, 3)
  let volume = 0
  for (let i = 1; i < samples.length; i++) {
    const [t, q, lo, hi] = samples[i]!
    const [prevTime, prevRate] = samples[i - 1]!
    expect(lo!).toBeLessThanOrEqual(q!)
    expect(hi!).toBeGreaterThanOrEqual(q!)
    volume += (t! - prevTime!) * (q! + prevRate!) / 2
  }
  expect(volume).toBeCloseTo(v.volumeMl!, 1)
  const source = page.getByRole('complementary', { name: 'Reconstruction inputs' })
  await expect(source.getByRole('link', { name: 'Open session' })).toHaveAttribute('href', '#/session/' + session.id)
  const next = demo.sessions.find(s => s.id !== session.id && s.voids.some(v => v.flowAvailable && v.volumeMl! > 0))!
  const nextVoid = next.voids.find(v => v.flowAvailable && v.volumeMl! > 0)!
  const picker = page.getByRole('combobox', { name: 'Void to reconstruct' })
  await picker.selectOption(next.id + ':' + nextVoid.index)
  await expect(source.getByRole('link', { name: 'Open session' })).toHaveAttribute('href', '#/session/' + next.id)
  await expect(picker).toHaveValue(next.id + ':' + nextVoid.index)
  await page.goBack()
  await expect(picker).toHaveValue(session.id + ':' + v.index)
})

test('flow lab keeps the measured peak when the reconstruction clamps it and explains the missing fit', async ({ page }) => {
  const reason = 'fewer than 21 eligible voids (n=1)'
  await page.route('**/data/derived.json', r => r.fulfill({ json: {
    schemaVersion: 1, demo: true, registry: [], days: [], sessions: [{ id: 'synthetic', voids: [
      { volumeMl: 300, qAvgMlS: .3, qMaxMlS: 30, flowAvailable: true, metrics: { [M.urineQmaxResidualZ]: { v: null, reason } } },
      { volumeMl: 220, qAvgMlS: 30, qMaxMlS: 4, flowAvailable: true },
    ] }],
  } }))
  await page.goto('/#/flow')
  await expect(page.locator('.clamp')).toContainText('lower than the measured peak')
  await expect(page.locator('.clamp .badge.modeled')).toBeVisible()
  const fit = page.getByRole('complementary', { name: 'Personal fit' })
  await expect(fit).toContainText(reason)
  await expect(fit).toContainText('1 of 2 voids have usable flow')
  await expect(fit.locator('.reference .badge')).toHaveCount(0)
  const source = page.getByRole('complementary', { name: 'Reconstruction inputs' })
  await expect(source.locator('dl > div').filter({ hasText: 'Measured peak flow' })).toContainText('30 mL/s')
  await expect(source.locator('dl > div').filter({ hasText: 'Reported active time' }).locator('.badge')).toHaveCount(0)
})
