import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('web browser suite', () => {
  it('starts its own loopback server for the production dashboard', async () => {
    vi.stubEnv('OTM_E2E_PORT', '5687')
    const config = (await import('../../playwright.web.config.ts')).default
    expect(config.testDir).toBe('./e2e-web')
    expect(config.projects?.map(p => p.use?.browserName)).toEqual(['chromium'])
    expect(config.webServer).toMatchObject({
      command: 'npx vite build --config vite.web.config.ts && node e2e-web/serve.ts',
      env: { OTM_E2E_PORT: '5687' },
      url: 'http://127.0.0.1:5687',
      reuseExistingServer: false,
    })
  })

  it('serves the synthetic fixtures even when the shell points elsewhere', async () => {
    vi.stubEnv('OTM_DERIVED_PATH', join(root, 'missing-derived.json'))
    vi.stubEnv('OTM_CONTEXT_PATH', join(root, 'missing-context.json'))
    const { fixtureOptions } = await import('../../e2e-web/serve.ts')
    expect(fixtureOptions.access.kind).toBe('open-demo')
    expect(fixtureOptions.uiRoot).toBe(join(root, 'dist/web'))
    expect(fixtureOptions.derivedFile).toBe(join(root, 'fixtures/demo/derived.json'))
    expect(existsSync(fixtureOptions.derivedFile)).toBe(true)
    const fixture = JSON.parse(readFileSync(join(root, 'fixtures/demo/context.json'), 'utf8'))
    expect(fixtureOptions.loadContext()).toEqual(fixture)
  })
})
