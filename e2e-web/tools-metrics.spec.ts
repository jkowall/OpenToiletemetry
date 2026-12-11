import type { Page } from '@playwright/test'
import type { MetricDef } from '../src/contracts/derived.ts'
import { demoContextJson, demoDerivedJson, expect, test } from './support.ts'

async function serveDemo(page: Page) {
  const demo = demoDerivedJson()
  await page.route('**/data/derived.json', route => route.fulfill({ json: demo }))
  return demo.registry as MetricDef[]
}

test('every registry entry carries its own id, label, scope and provenance', async ({ page }) => {
  const definitions = await serveDemo(page)
  await page.goto('/#/metrics')
  const entries = page.locator('li[data-metric-id]')
  await expect(entries).toHaveCount(definitions.length)
  const rendered = await entries.evaluateAll(items => items.map(row => ({
    id: row.getAttribute('data-metric-id'),
    kind: row.querySelector('[data-kind] > span')?.textContent,
    scope: row.querySelector('.scope')?.textContent,
    label: row.querySelector('strong')?.textContent,
  })))
  expect(rendered).toEqual(definitions.map(({ id, kind, scope, label }) => ({ id, kind, scope, label }))
    .sort((a, b) => a.id.localeCompare(b.id)))

  await page.getByRole('button', { name: 'modeled', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Scope', exact: true })).toHaveCount(1)
  await page.getByLabel('Scope', { exact: true }).selectOption('session')
  await expect(entries).toHaveCount(definitions.filter(d => d.kind === 'modeled' && d.scope === 'session').length)
  await page.getByRole('searchbox').fill('stool.length')
  await expect(entries).toHaveCount(1)
  await entries.getByRole('link').click()
  await expect(page).toHaveURL(/#\/metrics\?m=stool\.length$/)
  const spec = definitions.find(d => d.id === 'stool.length')!
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(spec.label)
  await expect(page.getByText(spec.description, { exact: true })).toBeVisible()
  await expect(page.getByText(spec.guard, { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: spec.citation!.text })).toHaveAttribute('href', spec.citation!.url!)
  await expect(page.getByText('Excluded from trends.', { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open session detail' })).toHaveAttribute('href', /^#\/session\//)
  await page.getByRole('link', { name: 'stool.volume.class' }).click()
  await expect(page.getByRole('heading', { name: 'Volume class', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Volume class', exact: true })).toBeVisible()
})

for (const width of [360, 1280]) {
  test(`metric index and definition fit ${width}px under both themes`, async ({ page }, info) => {
    await serveDemo(page)
    await page.setViewportSize({ width, height: 860 })
    await page.goto('/#/metrics')
    for (const theme of ['dark', 'light']) {
      await page.getByLabel('Appearance').selectOption(theme)
      await expect(page.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: info.outputPath(`metrics-index-${width}-${theme}.png`) })
      await page.locator('[data-metric-id="urine.flow.qmax_residual_z"] a').click()
      await expect(page.getByRole('heading', { name: /Volume-corrected peak flow/ })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: info.outputPath(`metrics-detail-${width}-${theme}.png`) })
      await page.getByRole('link', { name: 'All metrics' }).click()
    }
  })
}

test('partial registry and stale links stay readable', async ({ page }) => {
  await page.route('**/data/derived.json', route => route.fulfill({ json: {
    schemaVersion: 1, demo: true, sessions: [], days: [],
    registry: [null, { id: 'next/metric', kind: 'future', trendable: true, citation: { text: 'Unsafe link', url: 'javascript:alert(1)' } }],
  } }))
  await page.goto('/#/metrics?m=next%2Fmetric')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('next/metric')
  await expect(page.locator('main .metadata [data-kind]')).toHaveAttribute('data-kind', 'modeled')
  await expect(page.getByText('No guard supplied.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Unsafe link' })).toHaveCount(0)
  await page.goto('/#/metrics?m=absent')
  await expect(page.getByRole('heading', { name: 'Metric unavailable' })).toBeVisible()
  await page.getByRole('link', { name: 'All metrics' }).click()
  await page.getByRole('searchbox').fill('missing')
  await expect(page.getByRole('heading', { name: 'No matching metrics' })).toBeVisible()
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(page.locator('li[data-metric-id]')).toHaveCount(1)
})

test('usage links select the actual trend and reconstruction advertised by an entry', async ({ page }) => {
  await serveDemo(page)
  await page.route('**/data/context.json', route => route.fulfill({ json: demoContextJson() }))
  await page.goto('/#/metrics?m=urine.active_time')
  await page.getByRole('link', { name: 'Open in Trends' }).click()
  await expect(page.getByLabel('Metric to chart')).toHaveValue('urine.active_time')
  await page.goBack()
  const flowLink = page.getByRole('link', { name: 'Inspect a void in Flow lab' })
  const href = await flowLink.getAttribute('href')
  const selected = new URLSearchParams(href!.split('?')[1]).get('void')!
  await flowLink.click()
  await expect(page.getByLabel('Void to reconstruct')).toHaveValue(selected)
})
