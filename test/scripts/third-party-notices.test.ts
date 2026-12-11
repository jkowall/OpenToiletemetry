// The notices intro counts the dependency closure apart from the build tools whose runtime
// helpers were injected, and a helper's entry carries its core licence only (reverify-repo N2, N3).
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { BundledPackage } from '../../scripts/vite-third-party-notices.ts'
import { helperCoreLicense, parseNotices, readPackage, renderNotices } from '../../scripts/vite-third-party-notices.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))

const base = { version: '1.0.0', source: 'https://example.invalid/x', licenseFile: 'LICENSE', license: 'MIT' }
const pkg = (name: string, licenseText = 'MIT text'): BundledPackage => ({ ...base, name, licenseText })

const LAYERED = [
  '# Tool core license',
  'Tool is released under the MIT license:',
  '',
  'Copyright (c) Example Tool authors',
  '',
  '# Licenses of bundled dependencies',
  'The published artifact additionally contains code with the following licenses: ISC',
  '',
  '## chokidar',
  'License: MIT',
].join('\n')

/** The count stated in the intro, and the helper count of the "It also lists" line (0 when absent). */
function statedCounts(text: string): { closure: number; helpers: number } {
  const closure = /can come from \((\d+) packages?\)/.exec(text)?.[1]
  const helpers = /It also lists (\d+) build tools? /.exec(text)?.[1]
  return { closure: Number(closure), helpers: helpers === undefined ? 0 : Number(helpers) }
}

describe('notices intro counts', () => {
  it('counts the dependency closure without the helper packages, and names the helpers apart', () => {
    const text = renderNotices([pkg('a'), pkg('b'), pkg('rolldown'), pkg('vite')], '', ['vite', 'rolldown'])
    const entries = parseNotices(text)
    expect(entries).toHaveLength(4)
    expect(statedCounts(text)).toEqual({ closure: 2, helpers: 2 })
    expect(statedCounts(text).closure).toBe(entries.length - 2)
    expect(text).toContain('It also lists 2 build tools whose runtime helpers the bundler injected into this build: rolldown, vite.')
  })

  it('without helpers the stated count is the number of entries', () => {
    const text = renderNotices([pkg('a'), pkg('b'), pkg('c')])
    expect(statedCounts(text)).toEqual({ closure: 3, helpers: 0 })
    expect(text).not.toMatch(/build tools?/)
  })

  it('a helper name that is not among the packages is neither counted nor named', () => {
    const text = renderNotices([pkg('a')], '', ['vite'])
    expect(statedCounts(text)).toEqual({ closure: 1, helpers: 0 })
    expect(text).not.toMatch(/It also lists/)
  })

  it('uses the singular for one package and one build tool', () => {
    const text = renderNotices([pkg('a'), pkg('vite')], '', ['vite'])
    expect(text).toContain('(1 package)')
    expect(text).toContain('It also lists 1 build tool whose runtime helpers')
  })
})

describe('helper licence text', () => {
  it('helperCoreLicense keeps the first section and reports how many lines it cut', () => {
    const r = helperCoreLicense(LAYERED)
    expect(r.text).toBe(LAYERED.split('\n').slice(0, 4).join('\n'))
    expect(r.cut).toBe(5)
  })

  it('leaves a licence file with fewer than two headings untouched', () => {
    expect(helperCoreLicense('MIT License\n\nCopyright (c) X')).toEqual({ text: 'MIT License\n\nCopyright (c) X', cut: 0 })
    expect(helperCoreLicense('# Only heading\nbody')).toEqual({ text: '# Only heading\nbody', cut: 0 })
  })

  it('prints the core section and a note for a helper, but the whole file for a closure package', () => {
    const text = renderNotices([pkg('tool', LAYERED), pkg('lib', LAYERED)], '', ['tool'])
    const byName = new Map(parseNotices(text).map((e) => [e.name, e.body]))
    expect(byName.get('tool')).toContain('Copyright (c) Example Tool authors')
    expect(byName.get('tool')).not.toContain('## chokidar')
    expect(byName.get('tool')).toContain('LICENSE continues with the licences of the third-party code tool bundles')
    expect(byName.get('lib')).toContain('## chokidar')
  })

  it('the installed vite entry keeps its MIT notice and drops the dev-server dependency sections', () => {
    const vite = readPackage(join(root, 'node_modules/vite'))
    expect(vite?.licenseText).toMatch(/^## /m)
    const text = renderNotices([vite as BundledPackage], '', ['vite'])
    const body = parseNotices(text)[0]?.body ?? ''
    expect(body).toMatch(/Copyright \(c\) 2019-present, VoidZero Inc\. and Vite contributors/)
    expect(body).toMatch(/Permission is hereby granted, free of charge/)
    expect(body).not.toMatch(/^## /m)
    expect(statedCounts(text)).toEqual({ closure: 0, helpers: 1 })
  })
})
