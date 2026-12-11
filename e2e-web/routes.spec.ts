import type { DerivedDataset } from '../src/contracts/derived.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeScript } from '../web/lib/narrative.ts'
import type { Locator } from '@playwright/test'
import { CONTENT_SECURITY_POLICY } from '../src/cli/serve.ts'
import { NON_AFFILIATION, WELLNESS_NOTE } from '../src/contracts/legal.ts'
import { LOCKED_MESSAGE } from '#source/ui-core/lib/data.ts'
import { ROUTES, downloadBytes, expect, expectDrawn, pickSessions, snapshot, test } from './support.ts'

declare global {
  interface Window { recordCspViolation: (message: string) => Promise<void> }
}

const heavyChunk = /\/(?:stage3d|export|mediabunny)-[\w-]+\.js$/

test('each view, replay playback and a PNG export respect the production CSP', async ({ page }) => {
  const violations: string[] = []
  await page.exposeFunction('recordCspViolation', (message: string) => violations.push(message))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      void window.recordCspViolation(event.effectiveDirective + ' ' + event.blockedURI)
    })
  })

  const fixture = await page.request.get('/data/derived.json')
  expect(fixture.status()).toBe(200)
  expect((await fixture.json()).demo).toBe(true)
  const contextRequests: string[] = []
  page.on('request', req => {
    if (new URL(req.url()).pathname.endsWith('/data/context.json')) contextRequests.push(req.url())
  })
  const metaPolicy = CONTENT_SECURITY_POLICY.split('; ').filter(d => !d.startsWith('frame-ancestors ')).join('; ')
  for (const { hash, h1 } of [...ROUTES, { hash: '#/session/' + pickSessions().combined, h1: /Session detail/ }]) {
    const response = await page.goto('/' + hash)
    if (response) expect(response.headers()['content-security-policy']).toBe(CONTENT_SECURITY_POLICY)
    await expect(page.locator('meta[http-equiv="Content-Security-Policy" i]')).toHaveAttribute('content', metaPolicy)
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible()
    if (hash === '#/context') await expect(page.getByLabel('Context metric', { exact: true })).toBeVisible()
    const footer = page.getByRole('contentinfo')
    await expect(footer.getByText(NON_AFFILIATION, { exact: true })).toBeVisible()
    await expect(footer.getByText(WELLNESS_NOTE, { exact: true })).toBeVisible()
    if (hash === '#/') {
      const link = footer.getByRole('link', { name: 'Third-party notices' })
      await expect(link).toHaveAttribute('href', './THIRD_PARTY_NOTICES.txt')
      const notices = await page.request.get('/THIRD_PARTY_NOTICES.txt')
      expect(notices.status()).toBe(200)
      const text = await notices.text()
      expect(text).toContain(NON_AFFILIATION)
      for (const pkg of ['three', 'mediabunny', 'svelte', 'gifenc', '@observablehq/plot', 'd3-scale', 'clsx']) {
        expect(text).toMatch(new RegExp('^' + pkg + ' [0-9]', 'm'))
      }
    }
  }
  expect(contextRequests).toHaveLength(1)
  const replay = page.getByRole('region', { name: 'Session replay', exact: true })
  await expect(replay.getByRole('img', { name: /modeled/i })).toHaveAttribute('data-renderer', '3d')
  await replay.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(async () => Number(await replay.getByLabel('Replay time').inputValue())).toBeGreaterThan(0)
  await replay.getByRole('button', { name: 'Pause', exact: true }).click()
  await replay.getByRole('button', { name: 'Export', exact: true }).click()
  const download = page.waitForEvent('download')
  await replay.getByRole('button', { name: 'PNG, this frame', exact: true }).click()
  const bytes = await downloadBytes(await download)
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(violations).toEqual([])
})

test('the overview renders a still in 3D and opens the replay by keyboard', async ({ page }) => {
  const scripts: string[] = []
  page.on('request', req => { if (req.resourceType() === 'script') scripts.push(req.url()) })
  await page.goto('/#/trends')
  await expect(page.getByRole('heading', { name: 'Trends' })).toBeVisible()
  expect(scripts.filter(url => heavyChunk.test(url))).toEqual([])
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  const preview = page.getByRole('region', { name: 'Replay preview' })
  await expect(preview.locator('canvas')).toHaveAttribute('data-renderer', '3d')
  const still = await snapshot(page, 'canvas[data-renderer="3d"]')
  expectDrawn(still, 'overview still')
  expect((await snapshot(page, 'canvas[data-renderer="3d"]')).hash).toBe(still.hash)
  await preview.getByRole('button', { name: 'Explore replay' }).press('Enter')
  const replay = page.getByRole('region', { name: 'Session replay', exact: true })
  await expect(replay.getByRole('img', { name: /modeled/i })).toHaveAttribute('data-renderer', '3d')
  await expect(replay.getByLabel('Camera preset')).toHaveValue('hero')
  const clock = replay.getByRole('slider', { name: 'Replay time' })
  const dataset: DerivedDataset = await (await page.request.get('/data/derived.json')).json()
  const latest = dataset.sessions.at(-1)!
  const result = compileForDataset(latest, dataset)
  if (!result.ok) throw new Error(result.error)
  const curve = narrativeScript(result.script, latest).events.flatMap(e => e.kind === 'urine' ? e.curve : [])
  const strongest = curve.reduce((best, p) => p.q > best.q ? p : best)
  expect(Math.abs(Number(await clock.inputValue()) - strongest.t)).toBeLessThan(.02)
  expect(scripts.filter(url => heavyChunk.test(url))).toEqual([expect.stringMatching(/\/stage3d-/)])
})

test('a missing route offers the overview without fetching it or activating its navigation link', async ({ page }) => {
  const scripts: string[] = []
  page.on('request', req => { if (req.resourceType() === 'script') scripts.push(req.url()) })
  await page.goto('/#/nope')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  await expect(page).toHaveTitle('Page not found · OpenToiletemetry')
  await expect(page.getByRole('navigation', { name: 'Main' }).locator('[aria-current=page]')).toHaveCount(0)
  const home = page.getByRole('main').getByRole('link', { name: 'Go to Overview' })
  await expect(home).toHaveAttribute('href', '#/')
  expect(scripts.filter(url => heavyChunk.test(url) || /\/overview-[\w-]+\.js$/.test(url))).toEqual([])
  await home.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
})

test('a direct session route names the session in its breadcrumb and leaves the sidebar neutral', async ({ page }) => {
  await page.goto('/#/session/' + pickSessions().combined)
  await expect(page.getByRole('heading', { level: 1, name: /Session detail/ })).toBeVisible()
  await expect(page.locator('.crumb')).toContainText(/Session/)
  const nav = page.getByRole('navigation', { name: 'Main', exact: true })
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(0)
  // A visual highlight used to remain even though aria-current was absent.
  const colours = await nav.getByRole('link').evaluateAll(links => links.map(link => {
    const style = getComputedStyle(link)
    return [style.color, style.backgroundColor].join('|')
  }))
  expect(new Set(colours).size).toBe(1)
})

test('a locked dataset asks for the URL printed by serve and allows one access check at a time', async ({ page, guard }) => {
  guard.allow(/\b401\b.*derived\.json|derived\.json.*\b401\b/i)
  let requests = 0
  let release!: () => void
  const retryPending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/data/derived.json', async route => {
    requests++
    if (requests === 1) return route.fulfill({ status: 401, body: 'Unauthorized' })
    await retryPending
    await route.fulfill({ json: { schemaVersion: 1, registry: [], days: [], sessions: [] } })
  })
  await page.goto('/#/')
  await expect(page.getByRole('heading', { level: 1, name: 'Open the server URL' })).toBeVisible()
  await expect(page.getByRole('main')).toContainText(LOCKED_MESSAGE)
  await expect(page.getByRole('heading', { name: 'No data yet' })).toHaveCount(0)
  const retry = page.getByRole('button', { name: 'Check access again' })
  await retry.evaluate(button => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('Expected the access check button')
    button.click()
    button.click()
  })
  await expect(retry).toBeDisabled()
  await expect.poll(() => requests).toBe(2)
  release()
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  expect(requests).toBe(2)
})

test('the dataset notice lists entries left out during validation above the view', async ({ page }) => {
  await page.route('**/data/derived.json', route => route.fulfill({ json: {
    schemaVersion: 1, registry: [], days: [], sessions: [{ id: 'sample' }, {}],
  } }))
  await page.goto('/#/metrics')
  await expect(page.getByRole('heading', { level: 1, name: 'Metrics' })).toBeVisible()
  await expect(page.getByRole('status', { name: 'Dataset notices' })).toContainText('1 session entries without a usable id (or repeating one) were left out.')
})
async function expectPhoneImageClear(region: Locator) {
  const overlapping = await region.evaluate(root => {
    const canvas = root.querySelector('canvas')!
    const image = canvas.getBoundingClientRect()
    return [...root.querySelectorAll('button, p, label, span, b, a, select, input, summary')].filter(el => {
      if (el.contains(canvas) || el.getClientRects().length === 0) return false
      const box = el.getBoundingClientRect()
      if (box.width <= 1 && box.height <= 1) return false
      return Math.min(box.right, image.right) > Math.max(box.left, image.left)
        && Math.min(box.bottom, image.bottom) > Math.max(box.top, image.top)
    }).map(el => el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName)
  })
  expect(overlapping, 'labels and controls covering the phone replay').toEqual([])
}

for (const width of [390, 1280]) {
  test(`overview and session shell fit ${width}px in both themes`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 820 })
    for (const [name, hash] of [['overview', '#/'], ['session', '#/session/' + pickSessions().combined]] as const) {
      await page.goto('/' + hash)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const region = page.getByRole('region', { name: name === 'overview' ? 'Replay preview' : 'Session replay', exact: true })
      const canvas = region.locator('canvas')
      await expect(canvas).toHaveAttribute('data-renderer', '3d')
      const [stage, content] = await Promise.all([canvas.boundingBox(), page.getByRole('main').boundingBox()])
      if (width === 390 || name === 'session') expect(stage!.width).toBeGreaterThan(content!.width * .96)
      else expect(stage!.width).toBeGreaterThan(content!.width * .55)
      if (name === 'overview') {
        const readings = page.getByRole('region', { name: 'Latest session readouts' })
        await expect(readings.locator('.readout').first()).toBeVisible()
        const bounds = await readings.boundingBox()
        if (width === 390) expect(bounds!.y).toBeGreaterThanOrEqual(stage!.y + stage!.height)
        else expect(bounds!.x).toBeGreaterThanOrEqual(stage!.x + stage!.width - 1)
      }
      for (const theme of ['dark', 'light']) {
        await page.getByLabel('Appearance').selectOption(theme)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) })
      }
      if (width === 390 && name === 'overview') {
        await expectPhoneImageClear(region)
        await region.getByRole('button', { name: 'Explore replay' }).click()
        const active = page.getByRole('region', { name: 'Session replay', exact: true })
        await expect(active.getByLabel('Camera preset')).toBeVisible()
        await expectPhoneImageClear(active)
      }
    }
  })
}
test('the skip link and the phone menu work with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await page.goto('/#/metrics')
  const menu = page.getByRole('button', { name: 'Navigation menu' })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('link', { name: 'Trends', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Trends', exact: true })).toBeVisible()
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('link', { name: 'Skip to content' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()
  expect(new URL(page.url()).hash).toBe('#/trends')
})

test('a Pages-style subdirectory resolves the dataset, icons and lazy scene relative to its index', async ({ page, baseURL }) => {
  const prefix = '/public-demo/'
  const paths: string[] = []
  page.on('request', req => paths.push(new URL(req.url()).pathname))
  // Mount the exact production responses below a prefix as a static host would.
  await page.route('**/public-demo/**', async route => {
    const relative = new URL(route.request().url()).pathname.slice(prefix.length)
    const response = await route.fetch({ url: new URL(relative || '/', baseURL).href })
    await route.fulfill({ response })
  })
  await page.goto(prefix + '#/session/' + pickSessions().urine)
  await expect(page.locator('canvas[role=img]')).toHaveAttribute('data-renderer', '3d')
  expect(paths).toContain(prefix + 'data/derived.json')
  expect(paths.filter(p => !p.startsWith(prefix))).toEqual([])
})
