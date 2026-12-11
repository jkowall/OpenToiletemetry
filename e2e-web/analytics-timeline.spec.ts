import type { DerivedDataset } from '../src/contracts/derived.ts'
import { M } from '../src/contracts/metric-ids.ts'
import { fmtHour } from '#source/ui-core/lib/format.ts'
import { demoDerivedJson, expect, test } from './support.ts'

const demo = demoDerivedJson() as unknown as DerivedDataset

test('the Overview and Timeline show the same resolved duration and provenance', async ({ page }) => {
  const day = '2026-06-04'
  const sessions = [
    { id: 'vendor', start: day + 'T07:10:00Z', totalSessionS: 120, durationS: 122 },
    { id: 'elapsed', start: day + 'T07:20:00Z', durationS: 180 },
  ].map(s => ({ ...s, localDay: day }))
  await page.route('**/data/derived.json', r => r.fulfill({ json: {
    schemaVersion: 1, settings: { timezone: 'UTC' }, registry: [], sessions, days: [{ day }],
  } }))
  for (const hash of ['#/', '#/timeline']) {
    await page.goto('/' + hash)
    const region = page.locator(hash === '#/' ? '.recent' : '.index')
    for (const [id, expected, kind] of [['vendor', '2 min', 'measured'], ['elapsed', '3 min', 'derived']] as const) {
      const value = region.locator(`a[href="#/session/${id}"] .duration, a[href="#/session/${id}"] .elapsed`)
      await expect(value).toContainText(expected)
      await expect(value.locator('.badge')).toHaveAttribute('data-kind', kind)
    }
  }
})

for (const width of [360, 1280]) {
  test(`timeline fits ${width}px and exposes the entire recording`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 })
    await page.goto('/#/timeline')
    const chart = page.getByRole('region', { name: 'Session traces', exact: true })
    await expect(chart.locator('svg').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Timeline', exact: true })).toBeVisible()
    await expect(page.locator('.counts')).toContainText(demo.sessions.length.toLocaleString('en-US'))
    const badge = page.locator('.counts .badge').first()
    await expect(badge).toHaveCSS('letter-spacing', 'normal')
    await expect(badge).toHaveCSS('white-space', 'nowrap')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: info.outputPath('timeline-' + width + '.png') })

    await page.getByLabel('Days per page').selectOption({ label: 'All days' })
    await expect(page.getByLabel('Inspect day').locator('option')).toHaveCount(demo.days.length)
    const targets = await chart.locator('svg a').evaluateAll(links => links.map(link =>
      link.getAttribute('href') ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href')))
    expect([...new Set(targets)].sort()).toEqual(demo.sessions.map(s => '#/session/' + encodeURIComponent(s.id)).sort())
    await chart.locator('summary').click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('timeline filters session kinds and retains gap reasons and late records', async ({ page }) => {
  const gap = demo.days.find(d => d.inGap)!
  const late = demo.sessions.find(s => s.lateUpdate && s.hasUrination)!
  await page.goto('/#/timeline')
  await page.getByLabel('Days per page').selectOption({ label: 'All days' })
  await page.getByLabel('Inspect day').selectOption(gap.day)
  const index = page.getByRole('region', { name: 'Session index' })
  await expect(index).toContainText(gap.metrics[M.dayUrineVolume]!.reason!)
  await page.getByLabel('Inspect day').selectOption(late.localDay)
  await page.getByLabel('Session kind').selectOption(late.hasStool ? 'both' : 'urine')
  const record = index.locator('li a').filter({ hasText: fmtHour(late.localHour) }).filter({ hasText: 'Record updated late' }).first()
  await expect(record).toHaveAttribute('href', '#/session/' + encodeURIComponent(late.id))
  const matching = demo.sessions.filter(s => s.localDay === late.localDay && s.hasUrination && s.hasStool === late.hasStool)
  await expect(index.locator('li a')).toHaveCount(matching.length)
  await page.getByLabel('Clock window').selectOption(String(Math.floor(late.localHour)))
  await expect(record).toBeVisible()
  await record.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Session detail', exact: true })).toBeVisible()
})

test('unknown duration in the trace keeps its reason without a numeric span', async ({ page }) => {
  const d = { schemaVersion: 1, registry: [], settings: {timezone: 'UTC'}, sessions: [
    { id: 'synthetic-unknown', start: '2026-06-04T15:00:00Z', localDay: '2026-06-04', durationS: null, hasStool: true },
  ], days: [{ day: '2026-06-04', coverageOk: false }] }
  await page.route('**/data/derived.json', route => route.fulfill({ json: d }))
  await page.goto('/#/timeline')
  const chart = page.getByRole('region', { name: 'Session traces', exact: true })
  await chart.locator('summary').click()
  await expect(chart.locator('tbody tr').first()).toContainText('duration not measured')
  await expect(chart.locator('tbody tr').first()).not.toContainText('0 s')
  await expect(page.locator('.index li a > span')).toHaveText('duration not measured')
  await expect(page.locator('.index li a > span .badge')).toHaveCount(0)
})
