import type { Locator } from '@playwright/test'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { demoDerivedJson, expect, test } from './support.ts'

const fixture = () => demoDerivedJson() as unknown as DerivedDataset

async function openTable(chart: Locator): Promise<Locator> {
  await chart.locator('summary').click()
  const table = chart.getByRole('table')
  await expect(table).toBeVisible()
  return table
}

async function numericCell(row: Locator, column: number): Promise<number> {
  const value = await row.getByRole('cell').nth(column).innerText()
  return Number(value.replaceAll(',', ''))
}

for (const width of [360, 1280]) {
  test(`hydration charts and expanded tables fit at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({width, height: 830})
    await page.goto('/#/hydration')
    await expect(page.getByRole('heading', {level: 1, name: 'Hydration'})).toBeVisible()
    await expect(page.getByRole('region', { name: 'Daily voided volume', exact: true }).locator('svg').first()).toBeVisible()
    const count = page.locator('.instruments dd').first()
    expect(await count.evaluate(node => {
      const amount = document.createRange()
      amount.selectNodeContents(node.firstChild!)
      const bounds = amount.getBoundingClientRect()
      const unit = node.querySelector('small')!.getBoundingClientRect()
      return unit.top >= bounds.bottom || unit.left - bounds.right >= 3
    })).toBe(true)
    await page.screenshot({ path: info.outputPath(`hydration-${width}.png`), fullPage: true })
    for (const name of ['Daily voided volume', 'Voids by day and night', 'Void colour ribbon', 'Osmolality by time of day']) {
      const chart = page.getByRole('region', { name, exact: true })
      await expect(chart.locator('svg').first()).toBeVisible()
      await openTable(chart)
    }
    await expect(page.locator('main')).not.toContainText('Chart unavailable')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('daily volume, split counts, optical medians and colour match the demo tables', async ({page}) => {
  const ds = fixture()
  const days = ds.days.slice(-30)
  const day = days.find(d => d.coverageOk && typeof d.metrics[M.dayUrineVolume]?.v === 'number')!
  const source = ds.sessions.find(s => days.some(d => d.day === s.localDay) && s.voids.some(v => v.colorHex))!
  const colour = source.voids.find(v => v.colorHex)!.colorHex!
  await page.goto('/#/hydration')
  const daily = page.getByRole('region', { name: 'Daily voided volume', exact: true })
  const table = await openTable(daily)
  expect(await numericCell(table.getByRole('row').filter({hasText: day.day}), 1)).toBeCloseTo(Number(day.metrics[M.dayUrineVolume]!.v), 1)
  const gap = days.find(d => d.metrics[M.dayUrineVolume]?.v === null)!
  await expect(table.getByRole('row').filter({hasText: gap.day}).getByRole('cell').nth(1)).toHaveText(gap.metrics[M.dayUrineVolume]!.reason!)
  await expect(daily.locator('.otm-no-value')).toBeVisible()

  const split = await openTable(page.getByRole('region', { name: 'Voids by day and night', exact: true }))
  const splitRow = split.getByRole('row').filter({hasText: day.day})
  const total = Number(day.metrics[M.dayVoidCount]!.v)
  const night = Number(day.metrics[M.dayNightVoidCount]!.v)
  expect(await numericCell(splitRow, 1)).toBe(total)
  expect(await numericCell(splitRow, 2)).toBe(total - night)
  expect(await numericCell(splitRow, 3)).toBe(night)

  await page.getByRole('radio', {name: 'Osmolality', exact: true}).focus()
  await page.keyboard.press('Space')
  const opt = page.getByRole('region', { name: 'Daily median of osmolality estimate', exact: true })
  await expect(opt.locator('header .badge')).toContainText('derived')
  await expect(opt).toContainText('believed mOsm/kg, unverified')
  expect(await numericCell(opt.getByRole('row').filter({hasText: day.day}), 1)).toBeCloseTo(Number(day.metrics[M.dayOsmolalityMedian]!.v), 1)

  const colours = page.getByRole('region', { name: 'Void colour ribbon', exact: true })
  const ct = await openTable(colours)
  await expect(ct.getByRole('row').filter({hasText: source.localDay}).filter({hasText: colour}).first()).toBeVisible()
  await expect(colours.locator('svg a').first()).toBeAttached()
})

test('observed gaps with stale totals stay withheld while the recorded zero on a covered day survives', async ({page}) => {
  const ds = fixture()
  const recorded = ds.days.find(d => d.coverageOk && d.metrics[M.dayNightVoidCount]?.v === 0)!
  const gap = ds.days.find(d => d.inGap)!
  gap.metrics[M.dayUrineVolume] = { v: 99001 }
  const stale = ds.baselines[M.dayUrineVolume]!.find(p => p.day === gap.day)!
  stale.value = 99001
  ds.days = [recorded, gap]
  await page.route('**/data/derived.json', route => route.fulfill({json: ds}))
  await page.goto('/#/hydration')
  const volumes = await openTable(page.getByRole('region', { name: 'Daily voided volume', exact: true }))
  await expect(volumes.getByRole('row').filter({hasText: gap.day}).getByRole('cell').nth(1)).toContainText(/observed gap/i)
  const counts = await openTable(page.getByRole('region', { name: 'Voids by day and night', exact: true }))
  await expect(counts.getByRole('row').filter({hasText: recorded.day}).getByRole('cell').nth(3)).toHaveText('0')
  await expect(counts.getByRole('row').filter({hasText: gap.day})).toContainText(gap.metrics[M.dayVoidCount]!.reason!)
  await expect(page.locator('main')).not.toContainText('99,001')
})

test('the demo colour ribbon has entries and counts voids with recorded colour', async ({page}) => {
  // Colour is a within-void series on the real account (F3); every void with a valid series
  // has a colour, including those in visits with stool, where there is no volume.
  const ds = fixture()
  const days = new Set(ds.days.slice(-30).map(d => d.day))
  const coloured = ds.sessions.filter(s => days.has(s.localDay)).flatMap(s => s.voids).filter(v => v.colorHex)
  expect(coloured.length).toBeGreaterThan(0)
  await page.goto('/#/hydration')
  const count = page.locator('.instruments > div').filter({ has: page.locator('dt', { hasText: 'Voids with recorded colour' }) })
  const shown = Number((await count.locator('dd').innerText()).trim().split(/\s/)[0]!.replaceAll(',', ''))
  expect(shown).toBeGreaterThan(0)
  const ribbon = page.getByRole('region', { name: 'Void colour ribbon', exact: true })
  await expect(ribbon.locator('svg a').first()).toBeAttached()
  const table = await openTable(ribbon)
  expect(await table.getByRole('row').count()).toBeGreaterThan(1)
})
