/**
 * Shared helpers for the browser suite: the console and network guard, demo-session
 * selection, and canvas inspection. Everything here waits on state (animation frames, DOM
 * values), never on a timer.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test as base } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

// ---------------------------------------------------------------------------------------
// Routes

export interface RouteSpec {
  hash: string
  /** accessible name (or part of it) of the single h1 */
  h1: RegExp
}

export const ROUTES: readonly RouteSpec[] = [
  { hash: '#/', h1: /Overview/ },
  { hash: '#/timeline', h1: /Timeline/ },
  { hash: '#/trends', h1: /Trends/ },
  { hash: '#/flow', h1: /Flow lab/ },
  { hash: '#/hydration', h1: /Hydration/ },
  { hash: '#/stool', h1: /Stool ledger/ },
  { hash: '#/playground', h1: /What-if playground/ },
  { hash: '#/context', h1: /Context/ },
  { hash: '#/metrics', h1: /Metrics/ },
]

// ---------------------------------------------------------------------------------------
// Console and network guard

export interface Guard {
  /** problems seen so far, as readable lines */
  readonly problems: string[]
  /** forget problems whose text matches (for tests that provoke a failure on purpose) */
  allow(pattern: RegExp): void
}

/**
 * Every test gets a guard. At the end of the test any console error, uncaught page error,
 * failed request or HTTP status of 400 and above that was not explicitly allowed fails it.
 */
const guarded = base.extend<{ guard: Guard }>({
  guard: [
    async ({ page }, use) => {
      const problems: string[] = []
      const allowed: RegExp[] = []
      page.on('console', (m) => {
        if (m.type() === 'error') problems.push(`console.error: ${m.text()} (${m.location().url})`)
      })
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
      page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ''}`))
      page.on('response', (r) => {
        if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`)
      })
      await use({
        problems,
        allow(pattern) {
          allowed.push(pattern)
        },
      })
      const remaining = problems.filter((p) => !allowed.some((a) => a.test(p)))
      expect(remaining, 'console errors and failed requests').toEqual([])
    },
    { auto: true },
  ],
})


// ---------------------------------------------------------------------------------------
// Demo data (read from the committed fixture, the same file the dev server serves)

interface FixtureSession {
  id: string
  hasUrination: boolean
  hasStool: boolean
  localDay: string
  /** null when the session length was not measured (never read as 0) */
  durationS: number | null
  voids: { flowAvailable: boolean; volumeMl: number | null }[]
  stool: { bristol: number | null; tpWads: number | null } | null
}

const derivedPath = fileURLToPath(new URL('../fixtures/demo/derived.json', import.meta.url))
const stageExamplesPath = fileURLToPath(new URL('../web/stage/stage-examples.json', import.meta.url))
const contextPath = fileURLToPath(new URL('../fixtures/demo/context.json', import.meta.url))

let cached: FixtureSession[] | null = null
export function demoSessions(): FixtureSession[] {
  cached ??= (JSON.parse(readFileSync(derivedPath, 'utf8')) as { sessions: FixtureSession[] }).sessions
  return cached
}

/** The committed derived.json as plain JSON, for tests that serve a modified copy. */
export function demoDerivedJson(): Record<string, unknown> & { sessions: Record<string, unknown>[] } {
  return JSON.parse(readFileSync(derivedPath, 'utf8'))
}

/**
 * Serve the demo dataset with the frozen stage examples (web/stage/stage-examples.ts) added.
 * Tests that pin stage geometry to one particular stool replay one of these, so a
 * regenerated demo does not move them.
 */
export async function serveStageExamples(page: Page): Promise<void> {
  const ds = demoDerivedJson()
  const examples = (JSON.parse(readFileSync(stageExamplesPath, 'utf8')) as { sessions: Record<string, unknown>[] }).sessions
  ds.sessions = [...ds.sessions, ...examples].sort((a, b) => String(a.start).localeCompare(String(b.start)))
  await page.route('**/data/derived.json', (route) => route.fulfill({ json: ds }))
}

export function demoContextJson(): { schemaVersion: number; files: { source: string; points: { t: string; tEnd?: string; metric: string; v: number; unit: string }[] }[] } {
  return JSON.parse(readFileSync(contextPath, 'utf8'))
}

export interface PickedSessions {
  urine: string
  stool: string
  combined: string
}

/**
 * One session of each kind: urine only (with a usable flow), stool only, and both. A combined
 * visit has no volume or flow (the device reports neither in a visit with stool, F1), so it
 * is chosen by its flags alone.
 */
export function pickSessions(): PickedSessions {
  const all = demoSessions()
  const urine = all.find((s) => s.hasUrination && !s.hasStool && (s.durationS ?? 0) >= 30 && s.voids.some((v) => v.flowAvailable))
  const stool = all.find((s) => s.hasStool && !s.hasUrination)
  // with a few paper uses, so the replay has a cluster of paper events to choose from
  const combined = all.find((s) => s.hasStool && s.hasUrination && s.stool?.bristol != null && (s.stool.tpWads ?? 0) >= 3)
    ?? all.find((s) => s.hasStool && s.hasUrination && s.stool?.bristol != null)
  if (!urine || !stool || !combined) throw new Error('the demo fixture lacks a urine-only, stool-only or combined session')
  return { urine: urine.id, stool: stool.id, combined: combined.id }
}

// ---------------------------------------------------------------------------------------
// Replay helpers

export interface Snapshot {
  width: number
  height: number
  /** distinct colours in a sparse grid of samples */
  colours: number
  /** FNV-1a over every byte of the canvas pixels */
  hash: string
}

/** Pixel statistics of the replay canvas, taken once the picture has stopped changing. */
export function snapshot(page: Page, selector = 'canvas[role="img"]'): Promise<Snapshot> {
  return page.evaluate(async (sel) => {
    const canvas = document.querySelector<HTMLCanvasElement>(sel)
    if (!canvas) throw new Error(`no canvas matches ${sel}`)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas has no 2d context')
    const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()))
    const read = (): { colours: number; hash: string } => {
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let h = 0x811c9dc5
      for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i]!, 0x01000193) >>> 0
      const seen = new Set<number>()
      const stride = 4 * 7
      for (let i = 0; i < data.length; i += stride) seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!)
      return { colours: seen.size, hash: h.toString(16) }
    }
    // a drawn frame is stable once two consecutive animation frames give the same pixels
    let last = ''
    let out = read()
    for (let i = 0; i < 40; i++) {
      await frame()
      out = read()
      if (out.hash === last) break
      last = out.hash
    }
    return { width: canvas.width, height: canvas.height, ...out }
  }, selector)
}

/** The picture must contain something: more than a flat fill and a sprinkle of noise. */
export const MIN_COLOURS = 4

export function expectDrawn(s: Snapshot, what: string): void {
  expect(s.width, `${what}: canvas width`).toBeGreaterThan(100)
  expect(s.colours, `${what}: distinct colours`).toBeGreaterThanOrEqual(MIN_COLOURS)
}

// ---------------------------------------------------------------------------------------
// Canvas text spy
//
// Pixels cannot be read back as words without OCR, but every word a skin paints goes
// through fillText or strokeText. Recording those calls lets a test check what text was
// burned into a frame (the disclaimer, the DEMO watermark) and that no label was cut off,
// without depending on fonts or anti-aliasing.

export interface DrawnText {
  text: string
  /** true when the canvas was in the document (the interactive replay), false for an export canvas */
  live: boolean
}

/** Install the recorder. Call before page.goto. */
export async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __otmText: { text: string; live: boolean }[] }
    w.__otmText = []
    const protos = [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D].filter(Boolean)
    for (const C of protos) {
      for (const method of ['fillText', 'strokeText'] as const) {
        const original = C.prototype[method] as (this: unknown, ...args: unknown[]) => void
        C.prototype[method] = function (this: CanvasRenderingContext2D, text: string, ...rest: unknown[]) {
          const canvas = this.canvas as HTMLCanvasElement | OffscreenCanvas | undefined
          const live = !!canvas && 'isConnected' in canvas && canvas.isConnected
          w.__otmText.push({ text: String(text), live })
          return original.call(this, text, ...rest)
        } as never
      }
    }
  })
}

/** Forget what was recorded so far. */
export async function clearCanvasText(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as { __otmText: unknown[] }).__otmText.length = 0
  })
}

export async function canvasText(page: Page, which: 'live' | 'export'): Promise<string[]> {
  const all = await page.evaluate(() => (window as unknown as { __otmText: DrawnText[] }).__otmText)
  return [...new Set(all.filter((d) => d.live === (which === 'live')).map((d) => d.text))]
}

/** Strings that a skin shortened to fit: they end in an ellipsis. */
export function truncated(texts: readonly string[]): string[] {
  return texts.filter((t) => /(…|\.\.\.)\s*$/.test(t))
}

/** Bytes of a Playwright download. */
export async function downloadBytes(download: import('@playwright/test').Download): Promise<Buffer> {
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const c of stream) chunks.push(c as Buffer)
  return Buffer.concat(chunks)
}

export interface BandStats {
  width: number
  height: number
  /** distinct colours in the band */
  colours: number
  /** share of pixels that differ from the band's most common colour */
  inkShare: number
}

/** Decode an image in the page and measure a horizontal band of it (fractions of the height). */
export function measureBand(page: Page, bytes: Buffer, from: number, to: number, mime = 'image/png'): Promise<BandStats> {
  return page.evaluate(
    async ({ b64, from, to, mime }) => {
      const bin = atob(b64)
      const arr = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
      const bmp = await createImageBitmap(new Blob([arr], { type: mime }))
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const ctx = c.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      const y0 = Math.floor(bmp.height * from)
      const y1 = Math.max(y0 + 1, Math.floor(bmp.height * to))
      const { data } = ctx.getImageData(0, y0, bmp.width, y1 - y0)
      const counts = new Map<number, number>()
      for (let i = 0; i < data.length; i += 4) {
        const k = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
      const total = data.length / 4
      const top = Math.max(...counts.values())
      return { width: bmp.width, height: bmp.height, colours: counts.size, inkShare: (total - top) / total }
    },
    { b64: bytes.toString('base64'), from, to, mime },
  )
}

// ---------------------------------------------------------------------------------------
const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December'
/** Calendar dates in the forms the app or a skin could print: ISO, "5 Jan", "Jan 5", "5/1/2026". */
export const CALENDAR_DATE = new RegExp(
  `\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}\\s+(?:${MONTHS})\\b|\\b(?:${MONTHS})\\.?\\s+\\d{1,2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b`,
  'i',
)

/** Texts that name a session id of the fixture or a calendar date. */
export function identifyingTexts(texts: readonly string[], id: string): string[] {
  const ids = demoSessions().map((s) => s.id)
  return texts.filter((t) => t.includes(id.slice(0, 8)) || ids.some((x) => t.includes(x)) || CALENDAR_DATE.test(t))
}

/** The production server applies the CLI's real CSP. Keep network isolation under test
 * even if a future build has a different policy or starts an unexpected websocket. */
export const test = guarded.extend<{ originGuard: void }>({
  originGuard: [async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin
    const escaped: string[] = []
    await page.route(/^https?:/, async (route) => {
      if (new URL(route.request().url()).origin === origin) return route.fallback()
      escaped.push(route.request().url())
      await route.abort()
    })
    page.on('websocket', (ws) => {
      if (new URL(ws.url()).origin.replace(/^ws/, 'http') !== origin) escaped.push(ws.url())
    })
    await use()
    expect(escaped, 'network traffic to another origin').toEqual([])
  }, { auto: true }],
})
export { expect }
export async function openReplay(page: Page, id: string, renderer: '3d' | '2d' = '3d'): Promise<Locator> {
  await page.goto('/#/session/' + encodeURIComponent(id))
  const region = page.getByRole('region', { name: 'Session replay', exact: true })
  await expect(region.getByRole('img', { name: /modeled/i })).toHaveAttribute('data-renderer', renderer)
  await expect(region.getByRole('slider', { name: 'Replay time' })).toBeEnabled()
  return region
}
