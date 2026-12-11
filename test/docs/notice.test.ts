import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NON_AFFILIATION } from '../../src/contracts/legal.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const notice = readFileSync(join(root, 'NOTICE'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
  packages: Record<string, { dev?: boolean; license?: string }>
}

/** The bulleted dependency list in NOTICE: name and declared licence. */
const listed = [...notice.matchAll(/^- (\S+) \(([^)]+)\)$/gm)].map((m) => ({ name: m[1] as string, license: m[2] as string }))

describe('NOTICE', () => {
  it('names every direct runtime dependency and no package that is not one', () => {
    expect(listed.map((d) => d.name).sort()).toEqual(Object.keys(pkg.dependencies).sort())
  })

  it('states the licence each dependency declares in node_modules', () => {
    for (const { name, license } of listed) {
      const declared = (JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')) as { license?: string }).license
      expect(license, name).toBe(declared)
    }
  })

  it('names every licence in the runtime dependency tree and none outside the stated set', () => {
    const para = /licensed under (.+?) terms/.exec(notice.replace(/\s+/g, ' '))?.[1] ?? ''
    const stated = new Set(para.split(/,\s*|\s+and\s+/).map((s) => s.trim()).filter(Boolean))
    const inTree = new Set<string>()
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path === '' || entry.dev) continue
      inTree.add(String(entry.license))
    }
    expect([...inTree].sort()).toEqual([...stated].sort())
  })

  it('does not mention packages that are not dependencies', () => {
    expect(notice).not.toContain('canvas-record')
    expect(notice).not.toContain('ffmpeg')
  })

  it('repeats the upstream copyright lines of the GIF quantizer bundled inside gifenc', async () => {
    const { headerCopyrightLines } = await import('../../scripts/vite-third-party-notices.ts')
    const lines = headerCopyrightLines(readFileSync(join(root, 'node_modules/gifenc/src/pnnquant2.js'), 'utf8'))
    expect(lines.length).toBeGreaterThan(0)
    for (const l of lines) expect(notice).toContain(l)
    expect(notice).toContain('https://github.com/mcychan/PnnQuant.js')
    // the upstream licence (MPL-2.0), how it was established, and where the source form and licence text are
    const flat = notice.replace(/\s+/g, ' ')
    expect(flat).toContain('PnnQuant.js is licensed under the Mozilla Public License 2.0 (MPL-2.0)')
    expect(flat).toContain('Internet Archive capture of the repository page of 6 November 2020')
    expect(flat).toContain('Source Code Form is src/pnnquant2.js in the gifenc npm package')
    expect(flat).toContain('scripts/licenses/MPL-2.0.txt')
    expect(readFileSync(join(root, 'scripts/licenses/MPL-2.0.txt'), 'utf8')).toMatch(/^Mozilla Public License Version 2\.0\n/)
  })

  it('names the bundler packages whose runtime helpers the browser builds contain', () => {
    expect(notice).toMatch(/runtime helpers that the bundler injects/)
    for (const name of ['rolldown', 'vite']) expect(notice).toContain(name)
    expect(notice).toContain('VoidZero')
  })

  it('takes the non-affiliation line from the shared wording', () => {
    expect(notice.replace(/\s+/g, ' ')).toContain(NON_AFFILIATION)
  })
})
