/**
 * LIC-01: every production build ships THIRD_PARTY_NOTICES.txt listing the npm packages whose
 * code it can contain (the dependency closure of what the entry points import, so code one
 * package ships inside another's prebuilt dist is covered), with their licence text and source
 * location, and the build fails on a missing package or a licence outside the allow-list.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NON_AFFILIATION } from '../../src/contracts/legal.ts'
import { afterAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_ALLOWED_LICENSES,
  bundlerHelperRoots,
  embeddedUpstreamNotice,
  expectedPackages,
  headerCopyrightLines,
  licenseAllowed,
  licenseProblems,
  noticesCoverageProblems,
  packageNameOf,
  packageRootOf,
  parseNotices,
  readPackage,
  renderNotices,
  scanEntryImports,
} from '../../scripts/vite-third-party-notices.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))

describe('third-party notices helpers', () => {
  it('finds the package root of a module id, scoped or not, nested or not', () => {
    expect(packageRootOf('/r/node_modules/svelte/src/index.js')).toBe('/r/node_modules/svelte')
    expect(packageRootOf('\0/r/node_modules/@observablehq/plot/src/plot.js?x=1')).toBe('/r/node_modules/@observablehq/plot')
    expect(packageRootOf('/r/node_modules/a/node_modules/b/x.js')).toBe('/r/node_modules/a/node_modules/b')
    expect(packageRootOf('/r/web/main.ts')).toBeNull()
  })

  it('reads SPDX expressions against the allow-list', () => {
    expect(licenseAllowed('MIT', DEFAULT_ALLOWED_LICENSES)).toBe(true)
    expect(licenseAllowed('(MIT OR GPL-3.0)', DEFAULT_ALLOWED_LICENSES)).toBe(true)
    expect(licenseAllowed('MIT AND GPL-3.0', DEFAULT_ALLOWED_LICENSES)).toBe(false)
    expect(licenseAllowed('GPL-3.0', DEFAULT_ALLOWED_LICENSES)).toBe(false)
    expect(licenseAllowed('', DEFAULT_ALLOWED_LICENSES)).toBe(false)
    for (const id of ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'MPL-2.0', 'CC0-1.0', 'Unlicense']) {
      expect(licenseAllowed(id, DEFAULT_ALLOWED_LICENSES)).toBe(true)
    }
    for (const id of ['GPL-2.0', 'LGPL-3.0', 'AGPL-3.0', 'SSPL-1.0', 'CC-BY-NC-4.0', 'UNLICENSED', 'BUSL-1.1']) {
      expect(licenseAllowed(id, DEFAULT_ALLOWED_LICENSES)).toBe(false)
    }
  })

  it('maps import specifiers to package names', () => {
    expect(packageNameOf('three/addons/shaders/FXAAShader.js')).toBe('three')
    expect(packageNameOf('@observablehq/plot')).toBe('@observablehq/plot')
    expect(packageNameOf('svelte/store?x')).toBe('svelte')
    for (const s of ['./a.ts', '../b', '/abs.js', 'node:fs', 'fs', 'virtual:x', '\0id', '@scope']) expect(packageNameOf(s)).toBeNull()
  })

  it('requires the notice text for MPL-2.0', () => {
    const base = { version: '1.0.0', source: 'https://example.invalid/x', licenseFile: null }
    expect(licenseProblems([{ ...base, name: 'mpl', license: 'MPL-2.0', licenseText: null }]).join('\n')).toMatch(/mpl@1\.0\.0: .*must ship with its notice/)
    expect(licenseProblems([{ ...base, name: 'mpl', license: 'MPL-2.0', licenseText: 'Mozilla Public License Version 2.0' }])).toEqual([])
  })

  it('checks a rendered notices file for missing packages and non-permissive licences', () => {
    const base = { source: 'https://example.invalid/x', licenseFile: null }
    const text = renderNotices([
      { ...base, name: 'a', version: '1.0.0', license: 'MIT', licenseText: 'MIT text' },
      { ...base, name: 'gpl', version: '2.0.0', license: 'GPL-3.0', licenseText: 'GPL' },
      { ...base, name: 'mpl', version: '3.0.0', license: 'MPL-2.0', licenseText: 'no notice here' },
    ])
    const problems = noticesCoverageProblems(text, [
      { name: 'a', version: '1.0.0' },
      { name: 'internmap', version: '2.0.3' },
    ])
    expect(problems).toEqual([
      'internmap@2.0.3: missing from the notices',
      expect.stringMatching(/^gpl@2\.0\.0: licence "GPL-3\.0" is not in the allow-list/),
      'mpl@3.0.0: MPL-2.0 without its licence notice',
    ])
  })
})

describe('bundler runtime helpers (virtual modules with no node_modules path)', () => {
  it('maps vite and rolldown helpers to their installed packages and skips ordinary ids', () => {
    const r = bundlerHelperRoots(
      ['\0rolldown/runtime.js', '\0vite/preload-helper.js', '\0vite/modulepreload-polyfill.js', `\0${root}node_modules/svelte/x.js?commonjs`, `\0${root}web/main.ts`, `${root}web/main.ts`],
      `${root}web`,
    )
    expect(r.problems).toEqual([])
    expect(r.names).toEqual(['rolldown', 'vite'])
    expect(r.roots.map((d) => readPackage(d)?.name).sort()).toEqual(['rolldown', 'vite'])
    // their MIT notices name the copyright holder the emitted helpers belong to
    for (const d of r.roots) expect(readPackage(d)?.licenseText).toMatch(/VoidZero/)
  })

  it('fails on an injected module that no installed package owns', () => {
    const r = bundlerHelperRoots(['\0no-such-bundler-pkg-otm/runtime.js', '\0commonjsHelpers.js', '\0virtual:thing'], root)
    expect(r.roots).toEqual([])
    expect(r.problems).toHaveLength(3)
    expect(r.problems[0]).toMatch(/virtual module "no-such-bundler-pkg-otm\/runtime\.js".*no installed package owns it/)
  })

  it('names the helper packages in the rendered intro only when there are any', () => {
    const base = { version: '1.0.0', source: 'https://example.invalid/x', licenseFile: null, license: 'MIT', licenseText: 'MIT text' }
    expect(renderNotices([{ ...base, name: 'vite' }], '', ['vite'])).toMatch(/runtime helpers the bundler injected into this build: vite\./)
    expect(renderNotices([{ ...base, name: 'a' }])).not.toMatch(/runtime helpers/)
  })
})

describe('embedded upstream code (copyright lines that only a file header carries)', () => {
  it('reads the copyright lines of the leading comment only', () => {
    const src = '// Modified from:\n// https://example.invalid/x\n\n/* Algorithm\nCopyright (C) 2004 A and B\nCopyright (c) 2018 C\n* note */\n\nconst s = "Copyright 2099 not a header"\n'
    expect(headerCopyrightLines(src)).toEqual(['Copyright (C) 2004 A and B', 'Copyright (c) 2018 C'])
    expect(headerCopyrightLines('export const x = 1 // Copyright later\n')).toEqual([])
  })

  it('carries the PnnQuant.js notices for the installed gifenc quantizer, with the MPL-2.0 text and the Source Code Form', () => {
    const p = readPackage(`${root}node_modules/gifenc`)
    expect(p?.embeddedNoticeProblem).toBeUndefined()
    expect(p?.embeddedNotice).toMatch(/https:\/\/github\.com\/mcychan\/PnnQuant\.js/)
    expect(p?.embeddedNotice).toMatch(/Copyright \(C\) 2004-2019 Mark Tyler and Dmitry Groshev/)
    expect(p?.embeddedNotice).toMatch(/Copyright \(c\) 2018-2021 Miller Cy Chan/)
    // the upstream licence is MPL-2.0: its full text and the Source Code Form location travel with the file
    expect(p?.embeddedNotice).toMatch(/Licence of src\/pnnquant2\.js: MPL-2\.0\. Its full text follows\./)
    expect(p?.embeddedNotice).toMatch(/^Mozilla Public License Version 2\.0$/m)
    expect(p?.embeddedNotice).toMatch(/Exhibit B - "Incompatible With Secondary Licenses" Notice/)
    expect(p?.embeddedNotice).toMatch(/Source Code Form: https:\/\/www\.npmjs\.com\/package\/gifenc/)
    expect(p?.embeddedNotice).not.toMatch(/could not be established/)
  })

  it('fails the build when the named file or its copyright lines are gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'otm-embedded-'))
    try {
      const table = [{ package: 'p', file: 'q.js', description: 'd', licenseNote: 'n' }]
      expect(embeddedUpstreamNotice(dir, 'p', table).problem).toMatch(/q\.js .* is missing/)
      writeFileSync(join(dir, 'q.js'), '// nothing here\nexport {}\n')
      expect(embeddedUpstreamNotice(dir, 'p', table).problem).toMatch(/no longer carries upstream copyright lines/)
      expect(embeddedUpstreamNotice(dir, 'other', table)).toEqual({ text: null, problem: null })
      const withLicence = [{ ...table[0]!, license: 'MPL-2.0', licenseTextFile: join(dir, 'no-such-licence.txt') }]
      writeFileSync(join(dir, 'q.js'), '/* x\nCopyright (c) 2020 C\n*/\nexport {}\n')
      expect(embeddedUpstreamNotice(dir, 'p', withLicence).problem).toMatch(/MPL-2\.0 licence text for q\.js .* is missing/)
      writeFileSync(join(dir, 'no-such-licence.txt'), 'MIT License\n')
      expect(embeddedUpstreamNotice(dir, 'p', withLicence).problem).toMatch(/is not the MPL-2\.0 text/)
      const base = { name: 'p', version: '1.0.0', source: 'https://example.invalid/x', licenseFile: null, license: 'MIT', licenseText: 'MIT' }
      expect(licenseProblems([{ ...base, embeddedNoticeProblem: 'p: gone' }]).join('\n')).toMatch(/p@1\.0\.0: p: gone/)
      // coverage: an entry rendered without its embedded notice is a problem
      expect(noticesCoverageProblems(renderNotices([base]), [{ name: 'p', version: '1.0.0', embeddedNotice: 'Copyright X' }])).toEqual([
        'p@1.0.0: embedded upstream notice missing from the notices',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('expected set: the dependency closure of what the entry points import', () => {
  const dir = mkdtempSync(join(tmpdir(), 'otm-notices-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const pkg = (name: string, json: Record<string, unknown>, files: Record<string, string> = {}): void => {
    const root = join(dir, 'node_modules', name)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...json }))
    for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text)
  }
  // "outer" ships "inner" prebuilt inside its own dist: no module id would ever name inner
  pkg('outer', { license: 'MIT', dependencies: { inner: '1' } }, { LICENSE: 'MIT text', 'index.js': 'export const x = 1' })
  pkg('inner', { license: 'ISC' }, { LICENSE: 'ISC text' })
  pkg('copyleft', { license: 'GPL-3.0' }, { LICENSE: 'GPL text' })
  pkg('typesonly', { license: 'GPL-3.0' })
  pkg('unused', { license: 'GPL-3.0' })
  mkdirSync(join(dir, 'src', 'lazy'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ imports: { '#source/*': './src/*' } }))
  writeFileSync(join(dir, 'index.html'), '<script type="module" src="./src/main.ts"></script>')
  writeFileSync(join(dir, 'src', 'main.ts'), [
    "import { x } from 'outer'",
    "import type { T } from 'typesonly'",
    "import { type U } from 'typesonly'",
    "// import 'unused'",
    "const lazy = import.meta.glob('./lazy/*.ts')",
    "export { x, lazy }",
  ].join('\n'))
  writeFileSync(join(dir, 'src', 'lazy', 'one.ts'), "export * from './two.ts'")
  writeFileSync(join(dir, 'src', 'lazy', 'two.ts'), "export * from '#source/aliased.ts'")
  writeFileSync(join(dir, 'src', 'aliased.ts'), "export const y = await import('copyleft')")

  it('follows html scripts, relative and package imports, globs and dynamic imports, skipping types and comments', () => {
    const scan = scanEntryImports([join(dir, 'index.html')])
    expect([...new Set(scan.bare.map((b) => b.specifier))].sort()).toEqual(['copyleft', 'outer'])
    expect(scan.unresolved).toEqual([])
  })

  it('includes a dependency whose code ships inside another package, and fails a copyleft one by name', () => {
    const { packages, problems } = expectedPackages([join(dir, 'index.html')])
    expect(problems).toEqual([])
    expect(packages.map((p) => p.name).sort()).toEqual(['copyleft', 'inner', 'outer'])
    expect(licenseProblems(packages).join('\n')).toMatch(/^copyleft@1\.0\.0: licence "GPL-3\.0"/)
  })

  it('reports an import or a required dependency that is not installed', () => {
    pkg('broken', { license: 'MIT', dependencies: { ghost: '1' } })
    writeFileSync(join(dir, 'src', 'other.ts'), "import 'broken'\nimport 'nowhere'")
    const { problems } = expectedPackages([join(dir, 'src', 'other.ts')])
    expect(problems.join('\n')).toMatch(/nowhere: imported by .* but not installed/)
    expect(problems.join('\n')).toMatch(/ghost: dependency of broken but not installed/)
  })

  it('reports packages without licence information or with a licence outside the allow-list', () => {
    const base = { version: '1.0.0', source: 'https://example.invalid/x', licenseFile: null }
    const problems = licenseProblems([
      { ...base, name: 'ok', license: 'MIT', licenseText: 'MIT text' },
      { ...base, name: 'none', license: null, licenseText: null },
      { ...base, name: 'gpl', license: 'GPL-3.0', licenseText: 'GPL' },
    ])
    expect(problems).toHaveLength(2)
    expect(problems.join('\n')).toMatch(/none@1\.0\.0: no licence information/)
    expect(problems.join('\n')).toMatch(/gpl@1\.0\.0: licence "GPL-3.0" is not in the allow-list/)
    expect(renderNotices([{ ...base, name: 'ok', license: 'MIT', licenseText: 'MIT text' }])).toMatch(/ok 1\.0\.0\nLicense: MIT\nSource: https:\/\/example\.invalid\/x/)
  })
})

const SHIPPED_INSIDE_OTHERS = ['internmap', 'isoformat', 'interval-tree-1d', 'binary-search-bounds']

async function buildOutput(): Promise<{ text: string; ids: string[] }> {
  const { build } = await import('vite')
  const out = await build({
    configFile: `${root}vite.web.config.ts`,
    logLevel: 'silent',
    build: { write: false },
  })
  const outputs = (Array.isArray(out) ? out : [out]) as { output: { fileName: string; type: string; source?: unknown; modules?: Record<string, unknown> }[] }[]
  const files = outputs.flatMap((o) => o.output)
  const asset = files.find((f) => f.fileName === 'THIRD_PARTY_NOTICES.txt')
  expect(asset).toBeDefined()
  const ids = files.flatMap((f) => (f.type === 'chunk' && f.modules ? Object.keys(f.modules) : []))
  return { text: String(asset?.source), ids }
}

/** Every injected helper module in the build has its owning package, with its licence text, in the notices. */
function expectHelpersAttributed(text: string, ids: readonly string[]): void {
  const virtual = ids.filter((id) => id.startsWith('\0') && !id.includes('/node_modules/'))
  expect(virtual.length).toBeGreaterThan(0)
  for (const id of virtual) {
    const owner = id.slice(1).split('/')[0] as string
    expect(text, id).toMatch(new RegExp(`^${owner} \\d[^\\n]*\\nLicense: MIT\\n`, 'm'))
  }
  expect(text).toMatch(/Copyright \(c\) 2019-present, VoidZero Inc\. and Vite contributors/)
  expect(text).toMatch(/Copyright \(c\) 2024-present VoidZero Inc\. & Contributors/)
}

/** The GIF quantizer's upstream copyright lines appear in gifenc's entry. */
function expectQuantizerAttributed(text: string): void {
  const entry = parseNotices(text).find((e) => e.name === 'gifenc')?.body ?? ''
  expect(entry).toMatch(/Copyright \(C\) 2004-2019 Mark Tyler and Dmitry Groshev/)
  expect(entry).toMatch(/Copyright \(c\) 2018-2021 Miller Cy Chan/)
  expect(entry).toMatch(/github\.com\/mcychan\/PnnQuant\.js/)
  expect(entry).toMatch(/Licence of src\/pnnquant2\.js: MPL-2\.0\. Its full text follows\.\n\nMozilla Public License Version 2\.0\n/)
  expect(entry).toMatch(/Source Code Form: https:\/\/www\.npmjs\.com\/package\/gifenc/)
}

describe('production web build', () => {
  it('emits notices covering the dependency closure and its licence texts', { timeout: 120_000 }, async () => {
    const { text, ids } = await buildOutput()
    expectHelpersAttributed(text, ids)
    expectQuantizerAttributed(text)
    const expected = expectedPackages([`${root}web/index.html`])
    expect(expected.problems).toEqual([])
    expect(expected.packages.map((p) => p.name)).toEqual(expect.arrayContaining(['three', 'svelte', '@observablehq/plot', 'd3-array', 'd3-scale', 'mediabunny', 'gifenc', ...SHIPPED_INSIDE_OTHERS]))
    expect(noticesCoverageProblems(text, expected.packages)).toEqual([])
    expect(text).toMatch(/Permission is hereby granted/)
    expect(text).toMatch(/Permission to use, copy, modify, and\/or distribute/)
    expect(text).toMatch(/mediabunny [\d.]+\nLicense: MPL-2\.0\nSource: https:\/\//)
    expect(text).toMatch(/Mozilla Public License/)
    expect(text).toContain(NON_AFFILIATION)
  })
})
