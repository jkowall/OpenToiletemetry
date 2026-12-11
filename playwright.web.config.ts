import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const port = Number(process.env.OTM_E2E_PORT ?? 5283)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid OTM_E2E_PORT')
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e-web',
  outputDir: join(process.env.RUNNER_TEMP ?? tmpdir(), `otm-web-tests-${port}`),
  reporter: process.env.CI ? [['github'], ['html', { outputFolder: 'playwright-report', open: 'never' }]] : 'list',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  use: {
    baseURL,
    viewport: { width: 1280, height: 800 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  webServer: {
    command: 'npx vite build --config vite.web.config.ts && node e2e-web/serve.ts',
    env: { OTM_E2E_PORT: String(port) },
    url: baseURL,
    reuseExistingServer: false,
    stderr: 'pipe',
    timeout: 90_000,
  },
})
