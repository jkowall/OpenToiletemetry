/**
 * "serve" access in a real browser against dist/web (release-S1 / security-SEC-1, SEC-2, SEC-5).
 *
 * Each test starts its own keyed server on 127.0.0.1 plus a second, unrelated loopback
 * listener that records every header it receives. The data is the committed synthetic
 * demo, served through the key gate. The key must reach the dashboard through the #k=
 * fragment only, travel only in X-OTM-Key on same-origin /data/* requests, survive a
 * reload, leave the address bar, and never reach the other listener.
 */
import { createServer } from 'node:http'
import type { IncomingHttpHeaders, Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { loadContextBundleFile } from '../src/cli/context-bundle.ts'
import { ACCESS_KEY_HEADER, createStaticServer, listenLoopback } from '../src/cli/serve.ts'

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const KEY = 'TESTKEY_' + 'k'.repeat(35)

const UI_ROOT = local('../dist/web')
const LOCKED_MESSAGE = /Open the server URL/

async function close(server: Server): Promise<void> {
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
}

/** Another local service on 127.0.0.1: records what the browser sends it. */
async function startSniffer(): Promise<{ server: Server; port: number; seen: IncomingHttpHeaders[]; urls: string[] }> {
  const seen: IncomingHttpHeaders[] = []
  const urls: string[] = []
  const server = createServer((req, res) => {
    seen.push(req.headers)
    urls.push(req.url ?? '')
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><title>other</title><img src="/pixel"><script>fetch("/steal")</script>')
    } else {
      res.writeHead(204)
      res.end()
    }
  })
  const port = await listenLoopback(server, 0)
  return { server, port, seen, urls }
}

async function startKeyed(): Promise<{ server: Server; port: number }> {
  const server = createStaticServer({
    uiRoot: UI_ROOT,
    derivedFile: local('../fixtures/demo/derived.json'),
    loadContext: () => loadContextBundleFile(local('../fixtures/demo/context.json')),
    access: { kind: 'key', key: KEY },
  })
  return { server, port: await listenLoopback(server, 0) }
}

/** Every request the page makes: URL, and the key header when present. */
function recordRequests(page: Page): { url: string; key: string | undefined }[] {
  const out: { url: string; key: string | undefined }[] = []
  page.on('request', (r) => out.push({ url: r.url(), key: r.headers()[ACCESS_KEY_HEADER.toLowerCase()] }))
  return out
}

test.describe('serve access to the dashboard', () => {
  test('the #k= address unlocks the data, leaves the address bar and survives a reload', async ({ page }) => {
    const { server, port } = await startKeyed()
    try {
      const requests = recordRequests(page)
      const base = `http://127.0.0.1:${port}`
      const data = page.waitForResponse((r) => r.url() === `${base}/data/derived.json`)
      await page.goto(`${base}/#k=${KEY}`)
      expect((await data).status()).toBe(200)
      await expect(page).toHaveURL(`${base}/`)
      await expect(page.getByText(LOCKED_MESSAGE)).toHaveCount(0)

      // a hash route keeps working, and a reload keeps the key (sessionStorage)
      await page.goto(`${base}/#/trends`)
      const again = page.waitForResponse((r) => r.url() === `${base}/data/derived.json`)
      await page.reload()
      expect((await again).status()).toBe(200)
      await expect(page).toHaveURL(`${base}/#/trends`)

      // the key never travels in a URL; it is on every /data/* request and on nothing else
      for (const r of requests) {
        expect(r.url).not.toContain(KEY)
        if (new URL(r.url).pathname.startsWith('/data/')) expect(r.key, r.url).toBe(KEY)
        else expect(r.key, r.url).toBeUndefined()
      }
      expect(requests.some((r) => r.url.endsWith('/data/derived.json'))).toBe(true)
    } finally {
      await close(server)
    }
  })

  test('another listener on 127.0.0.1 never receives the key', async ({ page }) => {
    const { server, port } = await startKeyed()
    const sniffer = await startSniffer()
    try {
      const data = page.waitForResponse((r) => r.url().endsWith('/data/derived.json'))
      await page.goto(`http://127.0.0.1:${port}/#k=${KEY}`)
      expect((await data).status()).toBe(200)
      const done = page.waitForRequest((r) => r.url().endsWith('/steal'))
      await page.goto(`http://127.0.0.1:${sniffer.port}/`)
      await done
      await expect.poll(() => sniffer.urls).toContain('/steal')
      expect(sniffer.urls).toContain('/pixel')
      expect(JSON.stringify(sniffer.seen)).not.toContain(KEY)
      expect(sniffer.seen.every((h) => h.cookie === undefined)).toBe(true)
      const cookies = await page.context().cookies()
      expect(cookies).toEqual([])
    } finally {
      await close(sniffer.server)
      await close(server)
    }
  })

  test('a tab opened without the key shows the locked state, which names the printed address', async ({ page }) => {
    const { server, port } = await startKeyed()
    try {
      const data = page.waitForResponse((r) => r.url().endsWith('/data/derived.json'))
      await page.goto(`http://127.0.0.1:${port}/`)
      expect((await data).status()).toBe(401)
      await expect(page.getByText(LOCKED_MESSAGE).first()).toBeVisible()
      // ?k= is not a way in, and its value is never shown
      await page.goto(`http://127.0.0.1:${port}/?k=${KEY}`)
      await expect(page.getByText(LOCKED_MESSAGE).first()).toBeVisible()
      expect(await page.content()).not.toContain(KEY)
    } finally {
      await close(server)
    }
  })

  test('localhost is refused with the 127.0.0.1 address (SEC-5)', async ({ page }) => {
    const { server, port } = await startKeyed()
    try {
      const res = await page.goto(`http://localhost:${port}/#k=${KEY}`)
      expect(res?.status()).toBe(403)
      await expect(page.getByText(`http://127.0.0.1:${port}/`)).toBeVisible()
    } finally {
      await close(server)
    }
  })
})
