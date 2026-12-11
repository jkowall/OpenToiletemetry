import { expect, test } from './support.ts'

const routes = [
  ['timeline', 'Session traces'],
  ['trends?m=urine.volume', 'Daily median of void volume'],
  ['flow', 'Peak flow against volume'],
  ['hydration', 'Daily voided volume'],
  ['stool', 'Bristol distribution'],
] as const

test('linked chart marks stay out of the tab order and their tables provide keyboard links', async ({ page }) => {
  for (const [path, titles] of [
    ['flow', ['Peak flow against volume', 'Recent flow measurements']],
    ['hydration', ['Void colour ribbon', 'Osmolality by time of day']],
    ['timeline', ['Session traces']],
    ['stool', ['Session timing']],
  ] as const) {
    await page.goto('/#/' + path)
    if (path === 'stool') await page.getByRole('tab', { name: 'Timing and paper' }).click()
    for (const title of titles) {
      const chart = page.getByRole('region', { name: title, exact: true })
      const plot = chart.locator('.plot')
      for (const mode of ['light', 'dark']) {
        await page.getByLabel('Appearance').selectOption(mode)
        await expect(plot.locator('svg')).toHaveCSS('color', await page.locator('body').evaluate(el => getComputedStyle(el).color))
        await expect(plot.locator('svg a').first()).toHaveAttribute('tabindex', '-1')
        expect(await plot.locator('svg *').evaluateAll(nodes => nodes.filter(n => (n as SVGElement).tabIndex >= 0).length)).toBe(0)
      }
      await chart.getByText('View data as a table').click()
      const table = chart.getByRole('region', { name: title + ' data table', exact: true })
      await expect(table.getByRole('columnheader', { name: 'Session', exact: true })).toBeVisible()
      const link = table.getByRole('link', { name: 'Open session', exact: true }).first()
      await expect(link).toHaveAttribute('href', /^#\/session\/.+/)
      await link.focus()
      await expect(link).toBeFocused()
      const tableHrefs = await table.locator('tbody a').evaluateAll(nodes => nodes.map(n => n.getAttribute('href')))
      const plotHrefs = await plot.locator('svg a').evaluateAll(nodes => nodes.map(n => (n as SVGAElement).href.baseVal))
      expect(plotHrefs.some(href => tableHrefs.includes(href))).toBe(true)
    }
  }
})

test('forced colors distinguish the current page and the selected chart channel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.emulateMedia({ forcedColors: 'active' })
  await page.goto('/#/flow')
  const current = page.getByRole('navigation', { name: 'Main' }).locator('a[aria-current="page"]')
  const checked = page.getByRole('group', { name: 'Flow channel' }).locator('input:checked + span')
  for (const element of [current, checked]) {
    await expect(element).toHaveCSS('font-weight', '700')
    await expect(element).toHaveCSS('text-decoration-line', 'underline')
  }
})

for (const width of [360, 1280]) {
  test(`analytics plots follow appearance changes at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 })
    for (const [path, title] of routes) {
      await page.goto('/#/' + path)
      const plot = page.getByRole('region', { name: title, exact: true }).locator('.plot svg').first()
      await expect(plot).toBeVisible()
      for (const mode of ['dark', 'light']) {
        await page.getByLabel('Appearance').selectOption(mode)
        await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
        // The shared chart frame rebuilds SVG paints from tokens when the shell's theme changes.
        const ink = await page.locator('body').evaluate(el => getComputedStyle(el).color)
        await expect(plot).toHaveCSS('color', ink)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      }
      await page.screenshot({ path: info.outputPath(path.split('?')[0] + '-light-' + width + '.png') })
    }
  })
}
