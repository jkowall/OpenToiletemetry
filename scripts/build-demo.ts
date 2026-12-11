/**
 * Build the public demo site into dist/demo.
 *
 *   1. Refuse to run if the privacy guard (check-fixtures) fails, or if the committed demo fixtures
 *      are not synthetic (derived.json without demo === true, sessions with another user id,
 *      a context.json that is not a ContextBundle from the synthetic sources).
 *   2. Build the published data in memory from the fixed-seed generators (scripts/demo-data.ts)
 *      and refuse if it fails the same validation. Nothing is copied from disk, so a personal file
 *      placed in fixtures/demo can never be published by this script.
 *   3. Build the 3D replay frontend (web/, vite.web.config.ts), redirecting the output to
 *      dist/demo, with THIRD_PARTY_NOTICES.txt for every bundled package (demoNoticesPlugin).
 *   4. Write data/derived.json and data/context.json from the generated payload.
 *   5. Write .nojekyll so GitHub Pages serves files and folders as they are.
 *
 * Every refusal exits non-zero. The site uses relative URLs (vite base './'), so it works from any
 * sub-path. Usage: node scripts/build-demo.ts [repoRoot]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { NON_AFFILIATION } from '../src/contracts/legal.ts'
import { formatReport, runChecks } from './check-fixtures.ts'
import { thirdPartyNotices } from './vite-third-party-notices.ts'
import {
  buildDemoPayload,
  demoContextProblems,
  demoDerivedProblems,
  demoPayloadProblems,
  syntheticSessionProblems,
  type DemoPayload,
} from './demo-data.ts'

export interface BuildDemoResult {
  outDir: string
  copied: string[]
}

export class BuildRefused extends Error {}

function readJson(path: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new BuildRefused(`${label} is missing or not valid JSON.`)
  }
}

/** Throws BuildRefused with a plain message when the demo data cannot be published. */
export function assertPublishable(root: string): void {
  const report = runChecks(root)
  if (report.findings.length > 0) throw new BuildRefused(`privacy guard failed, refusing to build the demo.\n${formatReport(report)}`)
  const derived = readJson(join(root, 'fixtures/demo/derived.json'), 'fixtures/demo/derived.json')
  const problems = demoDerivedProblems(derived).map((p) => `fixtures/demo/derived.json: ${p}`)
  const sessionsPath = join(root, 'fixtures/demo/sessions.json')
  if (existsSync(sessionsPath)) {
    problems.push(...syntheticSessionProblems(readJson(sessionsPath, 'fixtures/demo/sessions.json')).map((p) => `fixtures/demo/sessions.json: ${p}`))
  }
  const contextPath = join(root, 'fixtures/demo/context.json')
  if (existsSync(contextPath)) {
    problems.push(...demoContextProblems(readJson(contextPath, 'fixtures/demo/context.json')).map((p) => `fixtures/demo/context.json: ${p}`))
  }
  if (problems.length > 0) throw new BuildRefused(`the demo fixtures are not synthetic; refusing to publish.\n  ${problems.join('\n  ')}`)
}

/** Throws BuildRefused when a payload about to be published is not the synthetic demo. */
export function assertPayloadPublishable(payload: Pick<DemoPayload, 'sessions' | 'derived' | 'context'>): void {
  const problems = demoPayloadProblems(payload)
  if (problems.length > 0) throw new BuildRefused(`the generated demo payload failed validation; refusing to publish.\n  ${problems.join('\n  ')}`)
}

/**
 * Write the data files and the .nojekyll marker into an already built site. The data comes from
 * the generators (or the payload passed in, which is validated first), never from a file on disk.
 * `root` is kept for compatibility and is not read.
 */
export function stageData(_root: string, outDir: string, payload: DemoPayload = buildDemoPayload()): string[] {
  // Validate the exact bytes that are written, not the objects they were made from.
  assertPayloadPublishable({
    sessions: payload.sessions,
    derived: JSON.parse(payload.derivedJson) as unknown as DemoPayload['derived'],
    context: JSON.parse(payload.contextJson) as unknown as DemoPayload['context'],
  })
  const dataDir = join(outDir, 'data')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'derived.json'), payload.derivedJson)
  writeFileSync(join(dataDir, 'context.json'), payload.contextJson)
  writeFileSync(join(outDir, '.nojekyll'), '')
  return ['data/derived.json', 'data/context.json', '.nojekyll']
}

/** The Vite config the public demo is built with: the 3D replay frontend under web/. */
export const DEMO_VITE_CONFIG = 'vite.web.config.ts'

/**
 * THIRD_PARTY_NOTICES.txt for the public demo. The published site redistributes the bundled
 * packages, so it must carry their licences (and the build must fail on a package without an
 * allowed one). When the frontend's own config already registers the notices plugin, this one
 * steps aside so the file is emitted once.
 */
export function demoNoticesPlugin(): Plugin {
  const inner = thirdPartyNotices({
    header: `OpenToiletemetry. Licensed under the Apache License, Version 2.0.\n${NON_AFFILIATION}`,
  })
  let active = true
  return {
    name: 'otm-demo-third-party-notices',
    apply: 'build',
    configResolved(config) {
      active = !config.plugins.some((p) => p.name === inner.name)
    },
    generateBundle(...args) {
      if (!active) return
      const hook = inner.generateBundle
      const fn = typeof hook === 'function' ? hook : hook?.handler
      return fn?.apply(this, args)
    },
  }
}

export async function buildDemo(root: string): Promise<BuildDemoResult> {
  assertPublishable(root)
  const payload = buildDemoPayload()
  assertPayloadPublishable(payload)
  const outDir = join(root, 'dist/demo')
  const { build } = await import('vite')
  // root comes from the config file (web/); only the output directory is redirected.
  await build({
    configFile: join(root, DEMO_VITE_CONFIG),
    logLevel: 'warn',
    plugins: [demoNoticesPlugin()],
    build: { outDir, emptyOutDir: true },
  })
  return { outDir, copied: stageData(root, outDir, payload) }
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)))
  try {
    const result = await buildDemo(root)
    console.log(`build-demo: wrote ${result.outDir} (${result.copied.join(', ')})`)
  } catch (err) {
    console.error(`build-demo: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}
