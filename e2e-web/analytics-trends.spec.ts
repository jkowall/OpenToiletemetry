import type { DerivedDataset } from '../src/contracts/derived.ts'
import { demoDerivedJson, expect, test } from './support.ts'

const fixture = demoDerivedJson() as unknown as DerivedDataset

for (const [id, explanation] of [['stool.length', 'is not trendable'], ['future/field', 'is not in the registry']] as const) {
  test('Trends explains the fallback for ' + id, async ({ page }) => {
    await page.goto('/#/trends?m=' + encodeURIComponent(id))
    const notice = page.getByRole('status').filter({ hasText: id })
    await expect(notice).toContainText(id + ' ' + explanation)
    await expect(notice.getByRole('link')).toHaveAttribute('href', '#/metrics?m=' + encodeURIComponent(id))
    await expect(page.getByLabel('Metric to chart')).toHaveValue('urine.volume')
    await expect(page.getByRole('region', { name: 'Daily median of void volume', exact: true })).toBeVisible()
  })
}

function priorCategoryCounts(target: string): number[] {
  const start = new Date(Date.parse(target + 'T00:00:00Z') - 28 * 86_400_000).toISOString().slice(0, 10)
  const counts = Array<number>(7).fill(0)
  for (const s of fixture.sessions) {
    const b = s.metrics['stool.bristol']?.v
    if (typeof b === 'number' && s.localDay >= start && s.localDay < target) counts[b - 1] = counts[b - 1]! + 1
  }
  return counts
}

for (const width of [360, 1280]) {
  test('Trends at ' + width + 'px keeps daily medians, gaps and provenance readable', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 })
    await page.goto('/#/trends?m=urine.day.volume')
    const main = page.getByRole('main')
    const chart = main.getByRole('region', { name: 'Daily voided volume', exact: true })
    await expect(chart.getByRole('heading', { name: 'Daily voided volume' })).toBeVisible()
    await expect(chart.locator('header .badge[data-kind="derived"]')).toBeVisible()
    const path = chart.locator('.otm-trend-line path')
    await expect(path).toHaveAttribute('d', /M.*M/)
    await page.screenshot({ path: info.outputPath('trends-' + width + '.png') })
    const gaps = fixture.days.filter(d => d.metrics['urine.day.volume']?.v === null)
    await expect(chart.locator('.otm-no-value > *')).toHaveCount(gaps.length)
    // At full width each date has a distinct pointer target, including missing dates.
    if (width === 1280) {
      const gapIndex = gaps.findIndex(d => d.inGap)
      await chart.locator('.otm-no-value > *').nth(gapIndex).hover()
      await expect(chart.locator('[aria-label="tip"]')).toContainText(/observed\s*gap/i)
    }
    await chart.getByText('View data as a table').click()
    // a combined visit leaves its day without a volume total (F1), so most demo days have none
    const first = fixture.days.find(d => typeof d.metrics['urine.day.volume']?.v === 'number')!
    const row = chart.getByRole('row').filter({ has: page.getByRole('cell', { name: first.day, exact: true }) })
    const cell = await row.getByRole('cell').nth(1).innerText()
    expect(Number(cell.split(' ')[0]!.replaceAll(',', ''))).toBeCloseTo(Number(first.metrics['urine.day.volume']?.v), 2)
    expect(cell).toContain('mL (derived)')
    const gap = gaps.find(d => d.inGap)!
    const absent = chart.getByRole('row').filter({ has: page.getByRole('cell', { name: gap.day, exact: true }) })
    await expect(absent.getByRole('cell').nth(1)).toHaveText(gap.metrics['urine.day.volume']!.reason!)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    const picker = main.getByLabel('Metric to chart')
    const offered = await picker.locator('option').evaluateAll(nodes => nodes.map(el => el.getAttribute('value')))
    expect(offered.sort()).toEqual(fixture.registry.filter(d => d.trendable && d.valueType === 'number' && d.kind !== 'modeled').map(d => d.id).sort())
    await picker.selectOption('urine.volume')
    await expect(main.getByRole('heading', { name: 'Daily median of void volume' })).toBeVisible()
    await expect(main.locator('section header .badge[data-kind="derived"]').first()).toBeVisible()
    await main.getByText('28 days', { exact: true }).click()
    await expect(main.getByRole('radio', { name: '28 days' })).toBeChecked()
    await expect(main.locator('dl')).toContainText('of 28')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('Bristol shows observed window counts and bounds from individual sessions', async ({ page }) => {
  await page.goto('/#/trends?m=stool.bristol')
  const chart = page.getByRole('region', { name: 'Daily median of Bristol type', exact: true })
  const distribution = page.getByRole('region', { name: 'Bristol category distribution', exact: true })
  await expect(chart.locator('.observed-category-range')).toBeVisible()
  await expect(chart.locator('.personal-band, .rolling-median, .otm-trend-line')).toHaveCount(0)
  await expect(distribution.locator('.distribution-cells rect').first()).toBeVisible()
  const target = fixture.days[50]!.day
  const counts = priorCategoryCounts(target)
  const observed = counts.flatMap((n, i) => n > 0 ? [i + 1] : [])
  const dateCell = page.getByRole('cell', { name: target, exact: true })
  await chart.getByText('View data as a table').click()
  await expect(chart.getByRole('row').filter({ has: dateCell })).toContainText('Types ' + observed[0] + ' to ' + observed.at(-1))
  await distribution.getByText('View data as a table').click()
  await expect(distribution.getByRole('row').filter({ has: dateCell }).getByRole('cell')).toHaveText([target, ...counts.map(String)])
})

test('the latest ordinal window names every type and its observation count', async ({ page }) => {
  await page.goto('/#/trends?m=stool.bristol')
  const target = fixture.days.at(-1)!.day
  const counts = priorCategoryCounts(target)
  const summary = page.getByRole('region', { name: 'Latest window counts by Bristol type' })
  await expect(summary.getByRole('heading')).toContainText(target)
  await expect(summary.locator('[data-kind="derived"]')).toBeVisible()
  await expect(summary.locator('dt')).toHaveText(counts.map((_, i) => 'Type ' + (i + 1)))
  await expect(summary.locator('dd')).toHaveText(counts.map(String))
})

test('a stale baseline cannot disclose an explicitly modeled day-level value', async ({ page }) => {
  const ds = demoDerivedJson() as unknown as DerivedDataset
  const id = 'urine.day.volume'
  ds.days[0]!.metrics[id] = { v: 991234, kind: 'modeled', lo: 900000, hi: 999999 }
  ds.baselines[id]![0]!.value = 991234
  // the first later day with a volume (a combined visit leaves a day without one, F1)
  const valued = ds.days.find((d, i) => i > 0 && typeof d.metrics[id]?.v === 'number')!
  valued.metrics[id]!.kind = 'measured'
  await page.route('**/data/derived.json', r => r.fulfill({ json: ds }))
  await page.goto('/#/trends?m=' + id)
  const chart = page.getByRole('region', { name: 'Daily voided volume', exact: true })
  await chart.getByText('View data as a table').click()
  await expect(chart.locator('tbody tr').first()).toContainText('Only modeled data is available for this day.')
  await expect(chart).not.toContainText(/991,?234/)
  await expect(chart.locator('header .badge')).toHaveCount(0)
  const legend = page.getByRole('list', { name: 'Chart legend' })
  await expect(legend.locator('li').filter({ hasText: 'Daily value' }).locator('[data-kind="measured"]')).toBeVisible()
  await expect(legend.locator('li').filter({ hasText: 'Daily value' }).locator('[data-kind="derived"]')).toBeVisible()
  await expect(chart.locator('tbody tr').filter({ has: page.getByRole('cell', { name: valued.day, exact: true }) })).toContainText('(measured)')
})

test('the latest readout carries the note when photo or manual entries were left out', async ({ page }) => {
  const ds = demoDerivedJson() as unknown as DerivedDataset
  const id = 'toilet.day.seated_time'
  const last = ds.days.at(-1)!
  const note = '5 of 6 records are visits with a duration; 1 photo or manual entry is left out'
  last.metrics[id] = { ...last.metrics[id]!, src: note }
  await page.route('**/data/derived.json', r => r.fulfill({ json: ds }))
  await page.goto('/#/trends?m=' + id)
  const readouts = page.getByRole('definition').filter({ hasText: note })
  await expect(page.getByTestId('latest-src')).toHaveText(note)
  await expect(readouts).toHaveCount(1)
})

test('the latest readout has no note when nothing was left out', async ({ page }) => {
  await page.goto('/#/trends?m=toilet.day.seated_time')
  await expect(page.locator('dl.readouts')).toBeVisible()
  await expect(page.getByTestId('latest-src')).toHaveCount(0)
})
