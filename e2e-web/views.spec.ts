import type { Page } from '@playwright/test'
import { expect, test } from './support.ts'
import { M } from '../src/contracts/metric-ids.ts'

test.use({ reducedMotion: 'reduce' })

const localData = (page: Page, json: unknown) =>
  page.route('**/data/derived.json', route => route.fulfill({ json }))

test('missing dataset explains setup and allows a retry after sync', async ({ page, guard }) => {
  guard.allow(/\b404\b.*derived\.json|derived\.json.*\b404\b/i)
  let synced = false
  await page.route('**/data/derived.json', route => synced
    ? route.fulfill({ json: { schemaVersion: 1, registry: [], days: [], sessions: [] } })
    : route.fulfill({ status: 404, body: 'No derived data' }))
  await page.goto('/#/')
  await expect(page.getByRole('heading', { level: 1, name: 'No data yet' })).toBeVisible()
  await expect(page.getByText('./data/derived.json', { exact: true })).toBeVisible()
  await expect(page.getByText('node bin/opentoiletemetry.js sync', { exact: true })).toBeVisible()
  const personal = page.getByRole('region', { name: 'Load your sessions' })
  await expect(personal.locator('pre').last()).toHaveText('opentoiletemetry serve')
  await expect(personal.locator('pre').nth(2)).toHaveText('npm run build:ui')
  await expect(personal).toContainText(/open the .*URL.*one-time access key/i)
  await expect(personal).not.toContainText('npm run dev')
  await expect(page.getByRole('region', { name: 'Explore the synthetic demo' }).locator('pre')).toHaveText('opentoiletemetry serve --demo')
  await expect(page.getByRole('main')).not.toContainText('npm run dev')
  synced = true
  await page.getByRole('button', { name: 'Check for a dataset again' }).click()
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No sessions recorded' })).toBeVisible()
  await page.goto('/#/firstrun')
  await expect(page.getByRole('region', { name: 'Load your sessions' })).toContainText('opentoiletemetry serve')
  await page.getByRole('button', { name: 'Check for a dataset again' }).click()
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible()
})

test('lifetime subtotals retain their source and coverage includes dropped sessions', async ({ page }) => {
  await localData(page, {
    schemaVersion: 1, registry: [], sessions: [], days: [],
    coverage: { sessionsDropped: { unparseableStart: 2, implausibleStart: 1 } },
    lifetime: { [M.lifetimeUrineVolume]: { v: 3.5, src: '8 of 12 voids have a volume' } },
  })
  await page.goto('/#/')
  const lifetime = page.getByRole('region', { name: 'Lifetime', exact: true })
  await expect(lifetime.getByTestId('lifetime-src').filter({ hasText: '8 of 12 voids have a volume' })).toBeVisible()
  const volume = lifetime.locator('dl > div').filter({ hasText: 'Captured urine' })
  expect(await volume.locator('.amount').textContent()).toBe('3.5\u202fL')
  await expect(volume.locator('.badge.derived')).toBeVisible()
  const note = page.getByTestId('sessions-dropped')
  await expect(note).toContainText('3 sessions were left out')
  await expect(note).toContainText('2 with a start time that could not be read')
})

test('a withheld daily total is a visible gap and the table keeps its reason', async ({ page }) => {
  const reason = 'Some session counts are missing'
  await localData(page, {
    schemaVersion: 1, registry: [], sessions: [], days: [
      { day: '2026-11-01', metrics: { [M.daySessionCount]: { v: 5 } } },
      { day: '2026-11-02', inGap: true, metrics: { [M.daySessionCount]: { v: null, reason: 'No sessions recorded (observed gap)' } } },
      { day: '2026-11-03', metrics: { [M.daySessionCount]: { v: null, reason } } },
    ],
  })
  await page.goto('/#/')
  const chart = page.getByRole('region', { name: 'Last 14 days', exact: true })
  await expect(chart.locator('svg text').filter({ hasText: /^×/ })).toHaveCount(2)
  await expect(chart.locator('svg title').filter({ hasText: reason })).toHaveCount(1)
  await chart.getByText('View data as a table', { exact: true }).click()
  const row = chart.getByRole('row').filter({ has: page.getByRole('cell', { name: '2026-11-03', exact: true }) })
  await expect(row.getByRole('cell').nth(1)).toHaveText(reason)
})

test('partial session keeps available records, withholds invalid scores and explains modeled ranges', async ({ page }) => {
  const session = {
    id: 'synthetic-partial',
    scores: { gutHealthScore: 3000 }, durationS: null, totalSessionS: null, localDay: '2026-01-20',
    localHour: 14.5, insights: { title: 'Recorded app insight', invalid: [] },
    metrics: {
      [M.throneGutHealth]: { v: null, reason: 'Source score is outside the reported range.' },
      [M.throneHydration]: { v: { nested: 'invalid' }, src: {} },
      [M.stoolLength]: { v: 12, kind: 'modeled', lo: 9, hi: 15 },
      'future.estimate': { v: 10, kind: 'unrecognised' },
      'future.invalid': null,
    },
    rawSeries: { ignored: null },
  }
  await localData(page, {
    schemaVersion: 1, demo: true, registry: [null], sessions: [null, session, session], days: [null],
  })
  await page.goto('/#/session/synthetic-partial')
  await expect(page.getByRole('heading', { level: 1, name: 'Session detail' })).toBeVisible()
  await expect(page.locator('.session-duration')).toHaveText('duration not measured')
  await expect(page.getByText('Recorded app insight', { exact: true })).toBeVisible()
  const score = page.locator(`[data-score="${M.throneGutHealth}"]`)
  await expect(score).toContainText('unavailable')
  await expect(score).toContainText('Source score is outside the reported range.')
  await expect(score.locator('.badge')).toHaveCount(0)
  await expect(score).not.toContainText('3000')
  const brokenScore = page.locator(`[data-score="${M.throneHydration}"]`)
  await expect(brokenScore).toContainText('unavailable')
  await expect(brokenScore.locator('.badge')).toHaveCount(0)

  const details = page.locator('details.all-metrics')
  await expect(details.locator('table')).toBeHidden()
  await details.locator('summary').focus()
  await page.keyboard.press('Enter')
  const banded = details.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /stool\.length/ }) })
  await expect(banded.locator('.badge.modeled')).toBeVisible()
  await expect(banded).toContainText('Range 9 to 15')
  const unknown = details.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /future\.estimate/ }) })
  await expect(unknown.locator('.badge.modeled')).toBeVisible()
  await expect(unknown).toContainText(/no band available/i)
  const button = banded.getByRole('button', { name: /provenance/i })
  await button.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button).toBeFocused()
})

test('invalid top-level dataset reports the schema error and keeps navigation available', async ({ page }) => {
  await localData(page, { schemaVersion: 4 })
  await page.goto('/#/session/missing')
  await expect(page.getByRole('heading', { level: 1, name: 'No data yet' })).toBeVisible()
  await expect(page.getByText(/Unsupported schemaVersion.*4/)).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('latest session opens the newest record and its neighbouring session links respect dataset order', async ({ page }) => {
  await localData(page, {
    schemaVersion: 1, registry: [], days: [], sessions: [
      { id: 'older / example', insights: { title: 'Earlier session insight' } },
      { id: 'newer # example', insights: { title: 'Latest session insight' } },
    ],
  })
  await page.goto('/#/')
  await page.getByRole('link', { name: 'Open session' }).click()
  await expect(page.getByText('Latest session insight', { exact: true })).toBeVisible()
  const neighbours = page.getByRole('navigation', { name: 'Neighbouring sessions' })
  await expect(neighbours.getByRole('link', { name: 'Next' })).toHaveCount(0)
  await neighbours.getByRole('link', { name: 'Previous' }).click()
  await expect(page.getByText('Earlier session insight', { exact: true })).toBeVisible()
  await expect(neighbours.getByRole('link', { name: 'Previous' })).toHaveCount(0)
  await neighbours.getByRole('link', { name: 'Next' }).click()
  await expect(page.getByText('Latest session insight', { exact: true })).toBeVisible()
})
