import { fileURLToPath } from 'node:url'
import { demoContextJson, demoDerivedJson, expect, test } from './support.ts'

const fixture = (file: string) => fileURLToPath(new URL('../fixtures/demo/' + file, import.meta.url))

for (const width of [360, 1280]) {
  test('context charts, source inventory and table at ' + width + 'px', async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 860 })
    await page.route('**/data/derived.json', route => route.fulfill({ path: fixture('derived.json') }))
    await page.route('**/data/context.json', route => route.fulfill({ path: fixture('context.json') }))
    await page.goto('/#/context?m=toilet.day.session_count')
    await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible()
    await expect(page.getByLabel('Daily toilet metric')).toHaveValue('toilet.day.session_count')
    await expect(page.getByRole('region', { name: 'Sessions', exact: true }).locator('svg').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Weather fixture' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Wearable fixture' })).toBeVisible()
    await expect(page.getByText('demo-weather', { exact: true })).toBeVisible()
    // the median void volume, not the day total: a combined visit leaves its day without a
    // total (F1), so too few days would pair for a correlation
    await page.getByLabel('Daily toilet metric').selectOption('urine.day.median_void')
    const contextMetric = page.getByLabel('Context metric', { exact: true })
    const sleep = contextMetric.locator('option').filter({ hasText: 'Sleep duration' })
    await contextMetric.selectOption(await sleep.getAttribute('value') ?? '')
    const series = page.getByRole('region', { name: 'Daily total · Sleep duration', exact: true })
    await expect(series.locator('svg').first()).toBeVisible()
    await expect(series.locator('[data-kind="derived"]')).toBeVisible()
    await expect(page.locator('.readout')).toContainText('does not show cause')
    await series.getByText('View data as a table').click()
    await expect(series.getByRole('table')).toBeVisible()
    await expect(series.getByRole('cell', { name: /h \(derived\)/ }).first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Daily pairs' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await series.getByText('View data as a table').click()
    await page.evaluate(() => window.scrollTo(0, 0))
    await testInfo.attach('Context ' + width, { body: await page.screenshot(), contentType: 'image/png' })
  })
}

test('missing context shows local connector setup and destinations', async ({ page, guard }) => {
  guard.allow(/(?:http 404:.*|console\.error: Failed to load resource:.*404.*)\/data\/context\.json/)
  await page.route('**/data/derived.json', route => route.fulfill({ path: fixture('derived.json') }))
  await page.route('**/data/context.json', route => route.fulfill({ status: 404, body: 'No context data' }))
  await page.goto('/#/context')
  await expect(page.getByRole('heading', { name: 'No context connectors configured' })).toBeVisible()
  await expect(page.getByText('opentoiletemetry context openmeteo', { exact: true })).toBeVisible()
  await expect(page.getByText(/archive-api\.open-meteo\.com/)).toBeVisible()
  await expect(page.getByText(/api\.prod\.whoop\.com/)).toBeVisible()
  await expect(page.getByText(/local Health export/)).toBeVisible()
})

test('a short bundle retains the pairing threshold and synthetic data guard', async ({ page }) => {
  const source = demoContextJson().files.find(f => f.source === 'demo-weather')!
  await page.route('**/data/derived.json', route => route.fulfill({ path: fixture('derived.json') }))
  await page.route('**/data/context.json', route => route.fulfill({ json: { schemaVersion: 1, files: [
    { ...source, points: source.points.slice(0, 1) },
  ] } }))
  await page.goto('/#/context')
  await expect(page.getByText('This is exploratory viewing, not an analysis: two lines moving together on a chart is often chance or a shared third thing.', { exact: true })).toBeVisible()
  await expect(page.locator('.readout')).toContainText(/at least 30/)
  await expect(page.getByText('A coefficient on so few days would mostly reflect chance, so none is calculated.', { exact: true })).toBeVisible()
  await expect(page.locator('.readout')).not.toContainText('Spearman rank correlation')
  await page.route('**/data/derived.json', route => route.fulfill({ json: { ...demoDerivedJson(), demo: false } }))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'No compatible context sources' })).toBeVisible()
  await expect(page.getByText(/Synthetic sources excluded.*demo-weather/)).toBeVisible()
})
