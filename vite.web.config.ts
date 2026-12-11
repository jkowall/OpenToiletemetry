import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Connect, type Plugin } from 'vite'
import {
  bundlerHelperRoots, thirdPartyNotices, noticesCoverageProblems, packageRoots, readPackage,
} from './scripts/vite-third-party-notices.ts'
import { CONTENT_SECURITY_POLICY } from './src/cli/serve.ts'
import { NON_AFFILIATION } from './src/contracts/legal.ts'
import { loadContextBundle, loadContextBundleFile } from './src/cli/context-bundle.ts'
import type { ContextBundle } from './src/contracts/context.ts'

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/**
 * Candidate sources for /data/derived.json in dev, first existing wins. With
 * OTM_DERIVED_PATH set, only that file: a missing real dataset answers 404 (the app's
 * first-run screen) rather than quietly showing the demo. Otherwise the demo fixture,
 * then the small bundled sample.
 */
export function derivedCandidates(env: Record<string, string | undefined> = process.env): string[] {
  const fromEnv = env.OTM_DERIVED_PATH
  if (fromEnv) return [fromEnv]
  return [
    local('./fixtures/demo/derived.json'),
    join(local('./src'), 'ui-core/dev/derived.sample.json'),
  ]
}

/**
 * The context bundle for /data/context.json in dev, built by the same code the CLI's
 * `serve` uses (src/cli/context-bundle.ts), so dev and serve answer alike:
 *  - OTM_CONTEXT_PATH set: a bundle file (like fixtures/demo/context.json) or a data
 *    directory whose context/<source>/data.json files are collected, as `serve` does;
 *  - otherwise, with OTM_DERIVED_PATH set (real data): null, i.e. a 404. The synthetic
 *    demo context is never served beside a non-demo derived file;
 *  - otherwise (the demo): the demo fixture bundle.
 * null means 404 ("no connectors configured").
 */
export function devContextBundle(env: Record<string, string | undefined> = process.env): ContextBundle | null {
  const fromEnv = env.OTM_CONTEXT_PATH
  if (fromEnv) {
    let isDir = false
    try {
      isDir = statSync(fromEnv).isDirectory()
    } catch {
      return null
    }
    return isDir ? loadContextBundle(fromEnv) : loadContextBundleFile(fromEnv)
  }
  if (env.OTM_DERIVED_PATH) return null
  return loadContextBundleFile(local('./fixtures/demo/context.json'))
}

// Published ESM (including Plot and d3-array) can already contain another package's
// implementation. Rolldown has no separate module ID for that embedded code.
export function productionDependencyRoots(emittedRoots: Iterable<string>): string[] {
  const roots = new Set(emittedRoots)
  for (const root of roots) {
    const manifest = join(root, 'package.json')
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    const resolve = createRequire(manifest).resolve
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      // Resolve from the owner, including nested installations and manifests hidden by exports.
      const dir = resolve.paths(name)?.map(path => join(path, name))
        .find(path => existsSync(join(path, 'package.json')))
      if (dir) roots.add(dir)
      else if (!Object.hasOwn(pkg.optionalDependencies ?? {}, name)) {
        throw new Error(`Missing production dependency ${name} of ${root}`)
      }
    }
  }
  return [...roots]
}

const header = `OpenToiletemetry. Licensed under the Apache License, Version 2.0.\n${NON_AFFILIATION}\n\nIncludes the declared production dependencies of bundled packages.`

// The shared generator scans source entries. Also check the closure of emitted
// modules, which may include a dependency introduced by a bundler transform, and the
// packages that own the bundler's injected runtime helpers (virtual modules such as
// \0rolldown/runtime.js, listed on their own, without their build-time dependencies).
const emittedNoticeCoverage: Plugin = {
  name: 'web-emitted-notice-coverage',
  apply: 'build',
  generateBundle(_options, bundle) {
    const notices = bundle['THIRD_PARTY_NOTICES.txt']
    if (notices?.type !== 'asset') this.error('Missing third-party notices')
    const ids = Object.values(bundle).flatMap(file => file.type === 'chunk' ? Object.keys(file.modules) : [])
    const roots = packageRoots(ids)
    const helpers = bundlerHelperRoots(ids, local('./'))
    const expected = [...productionDependencyRoots(roots), ...helpers.roots]
      .map(root => readPackage(root) ?? this.error('Missing manifest in ' + root))
    const problems = [...helpers.problems, ...noticesCoverageProblems(String(notices.source), expected)]
    if (problems.length) this.error(problems.join('\n'))
  },
}

const serveData: Connect.NextHandleFunction = (req, res, next) => {
  const path = req.url?.split('?')[0]
  if (path !== '/data/derived.json' && path !== '/data/context.json') return next()
  res.setHeader('Cache-Control', 'no-store')
  let body: Buffer | string | undefined
  try {
    if (path === '/data/derived.json') {
      const file = derivedCandidates().find((candidate) => existsSync(candidate))
      if (file) body = readFileSync(file)
    } else {
      const bundle = devContextBundle()
      if (bundle) body = JSON.stringify(bundle)
    }
  } catch (error) {
    if (path === '/data/derived.json') return next(error)
  }
  if (body === undefined) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(path === '/data/context.json' ? 'No context data' : 'No derived.json found')
    return
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(body)
}

const dataset: Plugin = {
  name: 'web-local-dataset',
  configureServer(server) {
    server.middlewares.use(serveData)
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== '/THIRD_PARTY_NOTICES.txt') return next()
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('The production build generates third-party notices from the packages in the bundle.\n')
    })
  },
  configurePreviewServer(server) { server.middlewares.use(serveData) },
}

// Static hosts can enforce the CLI policy through HTML, except for directives
// that browsers accept only in an HTTP header.
const metaPolicy: Plugin = {
  name: 'web-static-csp',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler() {
      const content = CONTENT_SECURITY_POLICY.split('; ')
        .filter(directive => !/^(?:frame-ancestors|sandbox|report-uri)\b/.test(directive))
        .join('; ')
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }]
    },
  },
}

export default defineConfig({
  root: local('./web'),
  cacheDir: join(tmpdir(), 'otm-web-vite-' + createHash('sha256').update(local('./web')).digest('hex').slice(0, 16)),
  optimizeDeps: { include: ['three', '@observablehq/plot', 'gifenc', 'mediabunny'] },
  base: './',
  plugins: [
    svelte({ configFile: local('./svelte.config.js') }),
    dataset,
    metaPolicy,
    thirdPartyNotices({ header }),
    emittedNoticeCoverage,
  ],
  server: { host: '127.0.0.1', fs: { allow: [local('./')] } },
  build: {
    target: 'es2022',
    outDir: local('./dist/web'),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        chunkFileNames(chunk) {
          if (chunk.facadeModuleId?.endsWith('/web/stage/index.ts')) return 'assets/stage3d-[hash].js'
          if (chunk.facadeModuleId?.includes('/node_modules/mediabunny/')) return 'assets/mediabunny-[hash].js'
          return 'assets/[name]-[hash].js'
        },
      },
    },
  },
})
